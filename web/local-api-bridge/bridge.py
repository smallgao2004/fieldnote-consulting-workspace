"""Loopback-only connector for the school's API; never stores API credentials."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
import json
import secrets
import socket

HOST, PORT = '127.0.0.1', 8792
UPSTREAM = 'https://aiapi.usst.edu.cn'
ORIGINS = {'https://smallgao2004.github.io', 'http://127.0.0.1:8790'}
TOKEN = secrets.token_urlsafe(32)
MAX_BODY = 8 * 1024 * 1024

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

class Handler(BaseHTTPRequestHandler):
    server_version = 'FIELDNOTE-Connector/1'

    def log_message(self, *args):
        pass  # API credentials, project text, and requests are never logged.

    def trusted(self):
        return (self.headers.get('Origin') in ORIGINS and
                self.headers.get('Host') == f'{HOST}:{PORT}')

    def reply(self, status, data, content_type='application/json; charset=utf-8'):
        self.send_response(status)
        origin = self.headers.get('Origin')
        if origin in ORIGINS:
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'authorization,content-type,x-fieldnote-bridge')
            self.send_header('Access-Control-Allow-Private-Network', 'true')
            self.send_header('Access-Control-Max-Age', '600')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Type', content_type)
        raw = json.dumps(data, ensure_ascii=False).encode('utf8') if not isinstance(data, bytes) else data
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        try:
            self.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_OPTIONS(self):
        if not self.trusted():
            return self.reply(403, {'error': '此网页无权连接本地服务。'})
        self.reply(204, b'')

    def do_GET(self):
        if not self.trusted():
            return self.reply(403, {'error': '请从 FIELDNOTE 平台连接。'})
        if self.path == '/healthz':
            return self.reply(200, {'service': 'fieldnote-school-api', 'version': 1, 'token': TOKEN,
                                    'upstream': UPSTREAM, 'stores_credentials': False})
        self.reply(404, {'error': '接口不存在。'})

    def do_POST(self):
        if not self.trusted() or not secrets.compare_digest(self.headers.get('X-Fieldnote-Bridge', ''), TOKEN):
            return self.reply(403, {'error': '本地连接已失效，请重新测试连接。'})
        if self.path != '/v1/chat/completions':
            return self.reply(404, {'error': '只允许访问学校的模型问答接口。'})
        if self.headers.get_content_type() != 'application/json':
            return self.reply(415, {'error': '请使用 JSON 请求。'})
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= MAX_BODY:
                return self.reply(413, {'error': '请求内容过大或为空。'})
            raw = self.rfile.read(size)
            if not isinstance(json.loads(raw), dict):
                raise ValueError()
            auth = self.headers.get('Authorization', '')
            if not auth.startswith('Bearer ') or len(auth) > 4096:
                return self.reply(401, {'error': '请填写学校 API Key。'})
            req = Request(UPSTREAM + self.path, raw,
                          headers={'Content-Type': 'application/json', 'Authorization': auth}, method='POST')
            with build_opener(NoRedirect).open(req, timeout=160) as response:
                self.reply(response.status, response.read(MAX_BODY), response.headers.get('Content-Type', 'application/json'))
        except HTTPError as error:
            # Preserve the provider status, without exposing authentication headers.
            self.reply(error.code, error.read(65536), error.headers.get('Content-Type', 'application/json'))
        except (TimeoutError, socket.timeout):
            self.reply(504, {'error': {'message': '学校模型响应超时，请稍后重试。'}})
        except (URLError, OSError):
            self.reply(502, {'error': {'message': '本地连接服务无法访问学校 API，请检查这台电脑的校园网或 VPN。'}})
        except (ValueError, TypeError):
            self.reply(400, {'error': '请求格式无效。'})

def main():
    try:
        server = ThreadingHTTPServer((HOST, PORT), Handler)
    except OSError:
        print('连接服务已在运行，或端口 8792 被占用。')
        return
    print(f'FIELDNOTE 学校 API 连接服务已启动：{HOST}:{PORT}', flush=True)
    print('仅接收 FIELDNOTE 页面请求，不保存密钥。关闭后学校 API 连接将停止。', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()

if __name__ == '__main__':
    main()
