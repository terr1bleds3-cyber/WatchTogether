import os
import tempfile
import unittest
from pathlib import Path
from fastapi.testclient import TestClient

temp = tempfile.TemporaryDirectory()
os.environ["UPLOAD_DIR"] = temp.name
from main import app

class ServerTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
    def tearDown(self):
        self.client.close()

    def test_upload_and_ranges(self):
        data = bytes(range(256)) * 30
        for ext, mime in [("mp4","video/mp4"),("webm","video/webm"),("ogv","video/ogg"),("ogg","video/ogg"),("mov","video/quicktime"),("m4v","video/mp4")]:
            with self.subTest(ext=ext):
                response = self.client.post("/api/upload", files={"file": (f"test.{ext}",data,mime)})
                self.assertEqual(response.status_code,200)
                url = response.json()["url"]
                self.assertEqual(response.json()["size"], len(data))
                self.assertEqual(response.json()["content_type"],mime)
                full = self.client.get(url)
                self.assertEqual(full.status_code,200)
                self.assertEqual(full.content,data)
                self.assertEqual(full.headers["content-type"],mime)
                self.assertEqual(full.headers["accept-ranges"],"bytes")
                self.assertIn("inline",full.headers["content-disposition"])
                for spec, expected, start, end in [("bytes=10-49",data[10:50],10,49),("bytes=-25",data[-25:],len(data)-25,len(data)-1),("bytes=100-",data[100:],100,len(data)-1)]:
                    result = self.client.get(url, headers={"Range":spec})
                    self.assertEqual(result.status_code,206)
                    self.assertEqual(result.content,expected)
                    self.assertEqual(result.headers["content-range"],f"bytes {start}-{end}/{len(data)}")
                    self.assertEqual(int(result.headers["content-length"]),len(expected))
                head = self.client.head(url)
                self.assertEqual(head.status_code,200)
                self.assertEqual(head.content,b"")
                self.assertEqual(int(head.headers["content-length"]),len(data))
                invalid=self.client.get(url,headers={"Range":"bytes=999999-"})
                self.assertEqual(invalid.status_code,416)
        self.assertEqual(self.client.get("/uploads/not-a-file.mp4").status_code,404)
        self.assertEqual(self.client.get("/uploads/"+"0"*32+".mp4").status_code,404)
        self.assertEqual(self.client.post("/api/upload",files={"file":("empty.mp4",b"","video/mp4")}).status_code,400)
        self.assertEqual(self.client.post("/api/upload",files={"file":("test.html",b"abc","text/html")}).status_code,400)

    def test_two_websockets(self):
        code=self.client.post("/api/rooms",json={"nickname":"Alice"}).json()["code"]
        url=self.client.post("/api/upload",files={"file":("test.mp4",b"1234","video/mp4")}).json()["url"]
        def receive(ws,kind):
            for _ in range(10):
                value=ws.receive_json()
                if value["type"]==kind: return value
            self.fail(f"missing {kind}")
        with self.client.websocket_connect(f"/ws/{code}?name=Alice") as a:
            receive(a,"state")
            with self.client.websocket_connect(f"/ws/{code}?name=Bob") as b:
                receive(b,"state")
                a.send_json({"type":"media","url":url,"kind":"direct","title":"Test"})
                for ws in [a,b]:
                    self.assertEqual(receive(ws,"media")["media"]["url"],url)
                    self.assertFalse(receive(ws,"sync")["playing"])
                    self.assertEqual(self.client.get(url,headers={"Range":"bytes=0-1"}).content,b"12")
                a.send_json({"type":"control","time":2,"playing":True})
                self.assertTrue(receive(b,"sync")["playing"])
                b.send_json({"type":"chat","text":"Hello"})
                for ws in [a,b]:
                    self.assertEqual(receive(ws,"chat")["item"]["name"],"Bob")
                a.send_json({"type":"sticker","sticker":"heart-bear"})
                for ws in [a,b]:
                    self.assertEqual(receive(ws,"chat")["item"]["sticker"],"heart-bear")
                b.send_json({"type":"ping"})
                receive(b,"pong")
            with self.client.websocket_connect(f"/ws/{code}?name=Bob") as again:
                state=receive(again,"state")["state"]
                self.assertEqual(state["media"]["url"],url)
                self.assertTrue(state["playing"])
                self.assertEqual(len(state["chat"]),2)
if __name__=="__main__":
    unittest.main()
