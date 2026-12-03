"""开发部署用的网页静态服务（scripts/dev-deploy.mjs web 上传到服务器）。

和 `python3 -m http.server` 一样提供目录里的文件；路径不存在且不在 /assets/ 下时返回 index.html，
这样会话地址（/h/<hostId>/sessions/<id>）直接打开或刷新也能进到网页。
用法：python3 web-static-server.py <目录> <端口>
"""
import http.server
import os
import sys

root, port = os.path.abspath(sys.argv[1]), int(sys.argv[2])


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=root, **kwargs)

    def send_head(self):
        path = self.path.split("?", 1)[0].split("#", 1)[0]
        if not path.startswith("/assets/") and not os.path.exists(self.translate_path(path)):
            self.path = "/index.html"
        return super().send_head()


http.server.ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
