#!/usr/bin/env python3
"""Offline stand-in for the KLIPY (Tenor compatible) and GIPHY GIF APIs.

Usage: server.py PORT LOGFILE
Valid keys are "testkey". Key "badkey" gets 401. Query "nothing" returns no
results, query "boom" a 500. Every request is appended to LOGFILE as JSON.
"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
MEDIA = os.path.join(HERE, 'media')
SIZES = [(220, 160), (220, 220), (220, 124), (220, 290), (220, 180), (220, 140)]
TOTAL = 60
PORT = int(sys.argv[1])
LOG = sys.argv[2]


def media(i, kind):
    n = i % len(SIZES)
    w, h = SIZES[n]
    scale = 2 if kind == 'full' else 1
    return f'http://127.0.0.1:{PORT}/media/{kind}{n}.gif', w * scale, h * scale


def tenor_item(i, q):
    def fmt(kind):
        url, w, h = media(i, kind)
        return {'url': url, 'dims': [w, h], 'duration': 0.6, 'size': 1000}
    return {
        'id': f'k{i}', 'title': f'{q or "trending"} {i}', 'content_description': f'{q or "trending"} gif {i}',
        'itemurl': f'https://klipy.example/{i}', 'url': f'https://klipy.example/s/{i}', 'tags': [],
        'media_formats': {'preview': fmt('still'), 'tinygif': fmt('anim'), 'gif': fmt('full')},
    }


def giphy_item(i, q):
    def fmt(kind):
        url, w, h = media(i, kind)
        return {'url': url, 'width': str(w), 'height': str(h)}
    return {
        'id': f'g{i}', 'title': f'{q or "trending"} {i}', 'alt_text': '', 'url': f'https://giphy.example/{i}',
        'images': {'fixed_width_small_still': fmt('still'), 'fixed_width_small': fmt('anim'), 'downsized': fmt('full')},
    }


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_json(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        url = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        with open(LOG, 'a', encoding='utf-8') as fh:
            fh.write(json.dumps({'path': url.path, 'q': q, 'ua': self.headers.get('User-Agent')}) + '\n')

        if url.path.startswith('/media/'):
            path = os.path.join(MEDIA, os.path.basename(url.path))
            if not os.path.exists(path):
                self.send_error(404)
                return
            with open(path, 'rb') as fh:
                data = fh.read()
            self.send_response(200)
            self.send_header('Content-Type', 'image/gif')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        key = q.get('key') or q.get('api_key')
        if key != 'testkey':
            self.send_json(401, {'result': False, 'errors': {'message': ['The provided API key is invalid.']}})
            return
        query = q.get('q', '')
        if query == 'boom':
            self.send_json(500, {'error': 'boom'})
            return
        limit = int(q.get('limit', '24'))
        total = 0 if query == 'nothing' else TOTAL

        if url.path in ('/klipy/v2/featured', '/klipy/v2/search'):
            start = int(q.get('pos') or 0)
            items = [tenor_item(i, query) for i in range(start, min(total, start + limit))]
            nxt = str(start + len(items)) if start + len(items) < total else ''
            self.send_json(200, {'results': items, 'next': nxt})
        elif url.path in ('/giphy/v1/gifs/trending', '/giphy/v1/gifs/search'):
            start = int(q.get('offset') or 0)
            items = [giphy_item(i, query) for i in range(start, min(total, start + limit))]
            self.send_json(200, {'data': items, 'pagination': {'offset': start, 'count': len(items), 'total_count': total},
                                 'meta': {'status': 200, 'msg': 'OK'}})
        else:
            self.send_json(404, {'result': False, 'errors': {'message': ['Route not found']}})


ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
