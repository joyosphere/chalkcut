"""No sockets: select a ready pipe, then accept one synthetic upload."""
import os
import signal
import sys
from io import BytesIO
from pathlib import Path
from threading import Event
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.modules.update(cv2=MagicMock(), numpy=MagicMock())
from studio import server

mode, root = sys.argv[1:]
port, chunk = 2987, 1024**2
r, w = os.pipe()
os.write(w, b'1')

def pause(size):
    staged, = Path(root, '.work').glob('*/source.mp4')
    assert staged.stat().st_size == size
    print('staged', size, flush=True)
    os.kill(os.getpid(), signal.SIGTERM if mode == 'body' else signal.SIGINT)
    Event().wait()  # A stalled request never helps shutdown finish.

class Body(BytesIO):
    def read(self, size):
        if mode == 'body' and size == 1:
            pause(chunk)
        return super().read(size)

wire = (f'POST /api/import HTTP/1.1\r\nHost: localhost:{port}\r\nConnection: close\r\n'
        f'Content-Length: {chunk+1}\r\nContent-Type: video/mp4\r\nX-Filename: test.mp4\r\n\r\n').encode()
client = MagicMock()
client.makefile.return_value = Body(wire + b'x' * (chunk+1))
listener = MagicMock()
listener.fileno.return_value = r
listener.gettimeout.return_value = None  # A blocking socket, backed here by the pipe.

def accept():
    os.read(r, 1)
    return client, ('127.0.0.1', 1)
listener.accept.side_effect = accept
sys.argv = ['studio', '--library', root, '--port', str(port)]
with (
    patch.object(server, "_field_import_allowed", return_value=True),
    patch.object(server.shutil, 'disk_usage', return_value=MagicMock(free=8*1024**3)),
    patch.object(server.socket, 'socket', return_value=listener),
    patch.object(server.HTTP, 'server_bind', lambda http: setattr(http, 'server_port', port)),
    patch.object(server.Studio, 'submit_import', lambda *args: pause(chunk+1)),
):
    server.main()
