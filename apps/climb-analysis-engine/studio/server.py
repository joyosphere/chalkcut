"""Private Mac field console. Only loopback requests from this origin are allowed."""
from __future__ import annotations
from contextlib import ExitStack
import argparse
import ipaddress
import json
import mimetypes
import os
import re
import shutil
import secrets
import signal
import socket
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

from . import media
from .library import Library
from .service import RESERVE, Studio

STATIC = Path(__file__).with_name('static').resolve()
ROOT = Path.home() / 'Movies' / 'ChalkCut Field Console'
MAX_UPLOAD = 8 * 1024 ** 3


def _field_import_allowed():
    # Field has no trusted grant for a newly supplied file.
    return False


class HTTP(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    def __init__(self,address,studio):
        if not ipaddress.ip_address(address[0]).is_loopback:
            raise ValueError('Loopback only.')
        self.studio=studio
        super().__init__(address, Handler)


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'ChalkCutLocal'
    def log_message(self, fmt,*args):
        # Keep personal filenames and camera details out of access logs.
        pass

    def _allowed(self):
        port=self.server.server_port
        hosts={f'localhost:{port}',f'127.0.0.1:{port}'}
        host=self.headers.get('Host','').lower()
        if host not in hosts or self.headers.get('Sec-Fetch-Site','')=='cross-site':
            return False
        origin=self.headers.get('Origin')
        return not origin or origin==f'http://{host}'

    def _start(self, status, content_type, length, **headers):
        self.send_response(status)
        for k,v in {'Content-Type':content_type, 'Content-Length':str(length),
                    'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
                    'Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin',
                    'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'", **headers}.items():
            self.send_header(k,str(v))
        self.end_headers()

    def _json(self,status,obj,**headers):
        data=json.dumps(obj, allow_nan=False, separators=(',',':')).encode()
        self._start(status,'application/json; charset=utf-8',len(data),**headers)
        if self.command!='HEAD':
            self.wfile.write(data)

    def _file(self,path,range_ok=False):
        try:
            f=path.open('rb') if path and path.is_file() else None
        except FileNotFoundError:
            # The library can prune an asset between the lookup and open.
            f=None
        if f is None:
            return self._json(404,{'error':'Not found.'})
        with f:
            total=os.fstat(f.fileno()).st_size
            first,last=0,total-1
            content=mimetypes.guess_type(str(path))[0] or 'application/octet-stream'
            extra={'Accept-Ranges':'bytes'} if range_ok else {}
            status=200
            req=self.headers.get('Range') if range_ok else None
            if req:
                match=re.fullmatch(r'bytes=(\d*)-(\d*)',req.strip())
                if match and any(match.groups()) and total>0:
                    a,b=match.groups()
                    if a:
                        first=int(a)
                        last=min(total-1,int(b)) if b else total-1
                    else:
                        first=max(0,total-int(b))
                else:
                    first=total
                if first>=total or first>last:
                    return self._start(416,content,0,**{'Content-Range':f'bytes */{total}',**extra})
                status=206
                extra['Content-Range']=f'bytes {first}-{last}/{total}'
            self._start(status,content,max(0,last-first+1),**extra)
            if self.command=='HEAD':
                return
            f.seek(first)
            left=last-first+1
            while left>0:
                buf=f.read(min(256*1024,left))
                if not buf:
                    break
                self.wfile.write(buf)
                left-=len(buf)

    def _get(self):
        if not self._allowed():
            return self._json(403,{'error':'Local origin required.'})
        path=unquote(urlsplit(self.path).path)
        svc=self.server.studio
        if path=='/api/health':
            return self._json(200,{'service':'chalkcut-field-console'})
        if path=='/api/launch-id' and getattr(self.server, 'launch_id', None):
            return self._json(200, self.server.launch_id)
        if path=='/api/status':
            return self._json(200,svc.snapshot())
        if path=='/api/cameras':
            try:
                cameras=media.cameras()
            except Exception as exc:
                return self._json(503,{'error':str(exc)})
            return self._json(200,{'cameras':cameras})
        if path=='/api/live.jpg':
            jpg,session,seq,t=svc.preview_packet()
            if not jpg:
                return self._start(204,'image/jpeg',0)
            tag=f'"{session}-{seq}"'
            info={'ETag':tag, 'X-Camera-Session':session, 'X-Frame-Sequence':seq,
                  'X-Frame-Time':t if t is not None else ''}
            if self.headers.get('If-None-Match')==tag:
                # A 304 carries no body; Content-Length is the representation size.
                return self._start(304,'image/jpeg',len(jpg),**info)
            self._start(200,'image/jpeg',len(jpg),**info)
            if self.command!='HEAD':
                self.wfile.write(jpg)
            return
        match=re.fullmatch(r'/media/([0-9a-f]{32})/([a-z]+\.(?:mp4|jpg|json))',path)
        if match:
            cid,name=match.groups()
            try:
                asset=svc.lib.asset(cid,name)
            except (ValueError,FileNotFoundError):
                asset=None
            return self._file(asset,name.endswith('.mp4'))
        if path=='/':
            path='/index.html'
        if path.startswith('/static/'):
            path=path[7:]
        try:
            local=(STATIC / path.lstrip('/')).resolve()
        except (ValueError,FileNotFoundError):
            return self._json(404,{'error':'Not found.'})
        if ('\x00' in path or not local.is_relative_to(STATIC) or
            local.suffix not in ('.html','.css','.js','.woff2','.woff','.ttf','.otf','.svg','.png','.ico')):
            return self._json(404,{'error':'Not found.'})
        return self._file(local)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        try:
            self._get()
        except (BrokenPipeError,ConnectionResetError):
            pass
        except (ValueError,OSError):
            self.close_connection=True

    def _body_length(self,limit):
        value=self.headers.get('Content-Length','')
        if self.headers.get('Transfer-Encoding') or not value.isdigit() or len(value)>14:
            raise ValueError('A valid Content-Length is required.')
        n=int(value)
        if n<=0 or n>limit:
            raise ValueError('Request is empty or exceeds the permitted size.')
        return n

    def _submit(self):
        svc=self.server.studio
        if not self._allowed():
            self.close_connection=True
            return self._json(403,{'error':'Local origin required.'})
        path=urlsplit(self.path).path
        if path=='/api/import' and not _field_import_allowed():
            self.close_connection=True
            return self._json(403,{'error':'File import is disabled in Field Console.'},Connection='close')
        ctype=self.headers.get('Content-Type','').split(';')[0]
        if path=='/api/import':
            if not (ctype.startswith('video/') or ctype=='application/octet-stream'):
                raise ValueError('Send a video file, not a form or URL.')
            n=self._body_length(MAX_UPLOAD)
            name=unquote(self.headers.get('X-Filename',''))
            if n+RESERVE>shutil.disk_usage(svc.lib.root).free:
                raise ValueError('Not enough disk space for this import.')
            jid,dest,writer=svc.begin_upload(name)
            try:
                with writer as f:
                    self.connection.settimeout(45)
                    left=n
                    while left:
                        part=self.rfile.read(min(1024*1024,left))
                        if not part:
                            raise ValueError('The upload was interrupted.')
                        f.write(part)
                        left-=len(part)
            except Exception as exc:
                svc.abort_upload(jid,'Local upload interrupted.')
                raise ValueError('Could not read the complete file.') from exc
            svc.submit_import(jid,dest)
            return self._json(202,{'id':jid})
        if path not in ('/api/live/start','/api/live/stop'):
            self.close_connection=True
            return self._json(404,{'error':'Not found.'})
        if ctype!='application/json':
            raise ValueError('JSON is required.')
        d=json.loads(self.rfile.read(self._body_length(8192)))
        if not isinstance(d,dict):
            raise ValueError('Expected a JSON object.')
        if path.endswith('/stop'):
            svc.stop_live()
        else:
            ident=str(d.get('device',''))
            rotate=d.get('rotation',0); require=d.get('require4k',True); ids=d.get('ids',[])
            if (not ident.isdigit() or len(ident)>4 or type(rotate) is not int or rotate not in (0,90,180,270)
                or type(require) is not bool):
                raise ValueError('Invalid camera, rotation or 4K mode.')
            svc.start_live(ident,rotate,require,ids)
        return self._json(202,{'ok':True})

    def do_POST(self):
        try:
            self._submit()
        except (BrokenPipeError,ConnectionResetError):
            pass
        except (ValueError,OSError,RuntimeError) as exc:
            self.close_connection=True
            self._json(409 if isinstance(exc,RuntimeError) else 400,{'error':str(exc)})


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--port',type=int,default=8746)
    parser.add_argument('--library',type=Path)
    parser.add_argument('--launcher-reopen', action='store_true', help=argparse.SUPPRESS)
    parser.add_argument('--launcher-start', action='store_true', help=argparse.SUPPRESS)
    args=parser.parse_args()
    if args.launcher_reopen and (args.library is None or not args.launcher_start):
        parser.error('--launcher-reopen requires --library and --launcher-start')
    os.umask(0o077)
    address = ('127.0.0.1', args.port)
    with ExitStack() as stack:
        if args.launcher_start:
            http = stack.enter_context(HTTP(address, None))
        svc = Studio(Library(args.library or ROOT, existing=args.launcher_reopen))
        stack.callback(svc.close)
        if args.launcher_start:
            http.studio = svc
            http.launch_id = secrets.token_hex(16)
        else:
            http = stack.enter_context(HTTP(address, svc))
        def stop(_signum,_frame):
            svc.shutdown_request.set()
        for sig in (signal.SIGINT,signal.SIGTERM):
            signal.signal(sig,stop)
        print(f'ChalkCut Field Console: http://127.0.0.1:{http.server_port}/ (camera off)',flush=True)
        if args.launcher_start:
            with os.fdopen(3, 'w') as ready:
                print(http.launch_id, file=ready)
        http.timeout = .25
        while not svc.shutdown_request.is_set():
            http.handle_request()

if __name__=='__main__':
    main()
