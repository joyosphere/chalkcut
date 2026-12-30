/* The reaper retains this one-shot record from before spawn through terminal poll.
 * It must be the sole waiter: no SIGCHLD auto-reap or competing waitpid. */
#include <Python.h>
#include <spawn.h>
#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>

#define NAME "chalkcut.mov_decoder"
typedef struct {
    uint64_t thread;
    pid_t parent, pid;
    enum { NEW, LIVE, FAILED, REAPED, LOST } state;
    int status, sent;
    PyObject *spec;  /* Own the immutable bytes behind argv and env. */
    char *env[2];
    char *argv[];
} Owner;

static void dispose(PyObject *cap) {
    Owner *r = PyCapsule_GetPointer(cap, NAME);
    Py_DECREF(r->spec);
    PyMem_Free(r);
}

/* Private caller supplies a trusted decoder, never a user-selected command. */
static PyObject *reserve(PyObject *self, PyObject *spec) {
    PyObject *path, *opts, *env;
    if (!PyArg_UnpackTuple(spec, "reserve", 3, 3, &path, &opts, &env)) return NULL;
    if (!PyTuple_CheckExact(opts) || !PyTuple_CheckExact(env))
        return PyErr_Format(PyExc_TypeError, "expected option and environment tuples");
    char *exe, *locale = NULL;
    if (PyBytes_AsStringAndSize(path, &exe, NULL) < 0) return NULL;
    if (exe[0] != '/') return PyErr_Format(PyExc_ValueError, "expected absolute decoder path");
    /* LC_ALL is the only supported key; an empty tuple means an empty environment. */
    if (PyTuple_GET_SIZE(env) > 1) return PyErr_Format(PyExc_ValueError, "expected at most LC_ALL");
    if (PyTuple_GET_SIZE(env)) {
        if (PyBytes_AsStringAndSize(PyTuple_GET_ITEM(env, 0), &locale, NULL) < 0) return NULL;
        if (strncmp(locale, "LC_ALL=", 7)) return PyErr_Format(PyExc_ValueError, "expected LC_ALL");
    }
    size_t n = (size_t)PyTuple_GET_SIZE(opts);
    if (n > (SIZE_MAX - sizeof(Owner)) / sizeof(char *) - 2) return PyErr_NoMemory();
    Owner *r = PyMem_Calloc(1, sizeof *r + (n + 2) * sizeof(char *));
    if (!r) return PyErr_NoMemory();
    r->parent = getpid();
    r->thread = PyThreadState_GetID(PyThreadState_Get());
    r->argv[0] = exe;
    r->env[0] = locale;
    for (size_t i = 0; i < n; i++) {
        if (PyBytes_AsStringAndSize(PyTuple_GET_ITEM(opts, i), &r->argv[i+1], NULL) < 0) {
            PyMem_Free(r);
            return NULL;
        }
    }
    PyObject *cap = PyCapsule_New(r, NAME, dispose);
    if (cap) r->spec = Py_NewRef(spec);
    else PyMem_Free(r);
    return cap;
}

static Owner *owner(PyObject *cap) {
    Owner *r = PyCapsule_GetPointer(cap, NAME);
    if (r && (getpid() != r->parent || PyThreadState_GetID(PyThreadState_Get()) != r->thread)) {
        PyErr_SetString(PyExc_RuntimeError, "not the decoder owner");
        return NULL;
    }
    return r;
}

/* All four descriptors remain caller-owned and stable from before this call
 * through its return (including errors). Never save borrowed numbers in Owner.
 * No stdio sources or aliases: staging cannot overwrite a later source. */
static int streams_from(PyObject *tuple, int fd[4]) {
    if (!PyTuple_CheckExact(tuple) || PyTuple_GET_SIZE(tuple) != 4) {
        PyErr_SetString(PyExc_TypeError, "expected (input, pixels, diagnostics, mapping)");
        return -1;
    }
    for (int i = 0; i < 4; i++) {
        PyObject *n = PyTuple_GET_ITEM(tuple, i);
        if (!PyLong_CheckExact(n)) {
            PyErr_SetString(PyExc_TypeError, "expected integer fd");
            return -1;
        }
        long v = PyLong_AsLong(n);
        if (v == -1 && PyErr_Occurred()) return -1;
        if (v < 3 || v > INT_MAX) goto invalid;
        for (int j = 0; j < i; j++) if (v == fd[j]) goto invalid;
        fd[i] = (int)v;
    }
    return 0;
invalid:
    PyErr_SetString(PyExc_ValueError, "expected distinct stream fds >= 3 in int range");
    return -1;
}

static int launch(Owner *r, pid_t *pid, const int *fd, posix_spawn_file_actions_t *a) {
    int e = 0;
    if (fd) {
        e = posix_spawn_file_actions_adddup2(a, fd[1], 1);
        if (!e) e = posix_spawn_file_actions_adddup2(a, fd[2], 2);
    }
#ifdef __APPLE__
    /* Same-number input and mapping must survive even when parent CLOEXEC is set. */
    if (!e && fd) e = posix_spawn_file_actions_addinherit_np(a, fd[0]);
    if (!e && fd) e = posix_spawn_file_actions_addinherit_np(a, fd[3]);
    posix_spawnattr_t attr;
    if (e) return e;
    e = posix_spawnattr_init(&attr);
    if (e) return e;
    e = posix_spawnattr_setflags(&attr, POSIX_SPAWN_CLOEXEC_DEFAULT);
    if (!e) e = posix_spawn(pid, r->argv[0], a, &attr, r->argv, r->env);
    posix_spawnattr_destroy(&attr);
#else
    /* Compact into child slots 0..3 before closefrom, then restore the two
     * argv-visible numbers. Move mapping first: input may itself belong at 3. */
    if (!e && fd) e = posix_spawn_file_actions_adddup2(a, fd[0], 0);
    if (!e && fd) e = posix_spawn_file_actions_adddup2(a, fd[3], 3);
    if (!e) e = posix_spawn_file_actions_addclosefrom_np(a, fd ? 4 : 0);
    if (!e && fd) {
        if (fd[3] != 3) e = posix_spawn_file_actions_adddup2(a, 3, fd[3]);
        if (!e) e = posix_spawn_file_actions_adddup2(a, 0, fd[0]);
        if (!e) e = posix_spawn_file_actions_addclose(a, 0);
        if (!e && fd[0] != 3 && fd[3] != 3) e = posix_spawn_file_actions_addclose(a, 3);
    }
    if (!e) e = posix_spawn(pid, r->argv[0], a, NULL, r->argv, r->env);
#endif
    return e;
}

static PyObject *spawn(PyObject *self, PyObject *args) {
    PyObject *cap, *streams = NULL;
    if (!PyArg_UnpackTuple(args, "spawn", 1, 2, &cap, &streams)) return NULL;
    Owner *r = owner(cap);
    if (!r) return NULL;
    if (r->state != NEW) return PyErr_Format(PyExc_RuntimeError, "spent decoder record");
    int fd[4];
    if (streams && streams_from(streams, fd) < 0) return NULL;
    pid_t pid;
    posix_spawn_file_actions_t actions;
    int error = posix_spawn_file_actions_init(&actions);
    if (!error) {
        error = launch(r, &pid, streams ? fd : NULL, &actions);
        posix_spawn_file_actions_destroy(&actions);
    }
    if (error) {
        r->state = FAILED;
        errno = error;
        return PyErr_SetFromErrno(PyExc_OSError);
    }
    r->pid = pid;
    r->state = LIVE;
    Py_RETURN_NONE;
}

static int refresh(Owner *r) {
    if (r->state == LIVE) {
        pid_t p = waitpid(r->pid, &r->status, WNOHANG);
        if (p > 0) { r->pid = 0; r->state = REAPED; }
        if (p < 0 && errno == ECHILD) { r->pid = 0; r->state = LOST; }
        if (p < 0) return -1;
    }
    if (r->state == LOST) { errno = ECHILD; return -1; }
    return 0;
}

static PyObject *poll_owner(PyObject *self, PyObject *cap) {
    Owner *r = owner(cap);
    if (!r) return NULL;
    if (refresh(r) < 0) return PyErr_SetFromErrno(PyExc_OSError);
    if (r->state == REAPED) return PyLong_FromLong(r->status);
    Py_RETURN_NONE;
}

static PyObject *stop(PyObject *self, PyObject *cap) {
    Owner *r = owner(cap);
    if (!r) return NULL;
    if (refresh(r) < 0) return PyErr_SetFromErrno(PyExc_OSError);
    if (r->state == LIVE && !r->sent) {
        if (kill(r->pid, SIGKILL) < 0) return PyErr_SetFromErrno(PyExc_OSError);
        r->sent = 1;
    }
    Py_RETURN_NONE;
}

/* LIVE includes an exited child whose status we have not collected yet. */
static PyObject *owns_child(PyObject *self, PyObject *cap) {
    Owner *r = owner(cap);
    return r ? PyBool_FromLong(r->state == LIVE) : NULL;
}

static PyMethodDef methods[] = {
    {"owns_child", owns_child, METH_O, NULL}, {"reserve", reserve, METH_VARARGS, NULL},
    {"spawn", spawn, METH_VARARGS,
     "spawn(record[, (input, pixels, diagnostics, mapping)])\n"
     "Keep four distinct fds >= 3 open and unchanged until spawn returns or raises. "
     "Input and mapping retain their numbers; pixels and diagnostics become 1 and 2. "
     "The caller owns every fd on success and failure."},
    {"poll", poll_owner, METH_O, NULL}, {"stop", stop, METH_O, NULL}, {NULL}
};
static struct PyModuleDef module = {PyModuleDef_HEAD_INIT, "_native_owner", NULL, 0, methods};
PyMODINIT_FUNC PyInit__native_owner(void) { return PyModule_Create(&module); }
