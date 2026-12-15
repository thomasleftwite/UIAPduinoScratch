from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
code=(Path(__file__).resolve().parents[1]/'xcratch/uiapduino-scratch.mjs').read_bytes()
import threading
class OnlyR11(BaseHTTPRequestHandler):
 def do_GET(self):
  if self.path.split('?')[0]!='/uiapduino-scratch.mjs':return self.send_error(404)
  self.send_response(200)
  self.send_header("Content-Type","text/javascript; charset=utf-8")
  self.send_header("Access-Control-Allow-Origin","https://xcratch.github.io")
  self.send_header("Access-Control-Allow-Private-Network","true")
  self.send_header("Cache-Control","no-store")
  self.send_header("Content-Length",str(len(code)))
  self.end_headers()
  if self.command=="GET":self.wfile.write(code)
 do_OPTIONS=do_GET
if __name__ == '__main__':
 server = ThreadingHTTPServer(("127.0.0.1",18711),OnlyR11)
 timer=threading.Timer(1800,server.shutdown)
 timer.daemon=True
 timer.start()
 server.serve_forever()