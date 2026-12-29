"""Regression checks for opaque Studio and Store frames."""
import base64
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from aiohttp import web
from aiohttp.test_utils import AioHTTPTestCase

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import gateway


class StudioMedia(AioHTTPTestCase):
    async def get_application(self):
        async def entry(request):
            if request.match_info.get("id") == "reader":
                request["store_manifest"] = {"permissions": ["documents"]}
            return web.Response(text="test", content_type="text/html")

        app = web.Application(middlewares=[gateway.security])
        app.on_response_prepare.append(gateway.headers)
        app.router.add_get("/store-apps/_studio/index.html", entry)
        app.router.add_get("/store-apps/{id}/{version}/index.html", entry)
        app.router.add_get("/api/media/{identifier}", gateway.media)
        return app

    async def test_policy(self):
        origin = "https://desktop.example.org"
        with patch.object(gateway, "ORIGINS", {origin}):
            for path, allowed in [("_studio/index.html", False), ("_studio/index.html?documents=1", True),
                                  ("reader/1.0.0/index.html", True), ("other/1.0.0/index.html?documents=1", False)]:
                response = await self.client.get("/store-apps/" + path, headers={"Host": "desktop.example.org"})
                policy = response.headers["Content-Security-Policy"]
                self.assertNotIn("allow-same-origin", policy)
                self.assertNotIn("/api/media/", policy)
                for directive in ("media-src", "connect-src"):
                    rules = [s for s in policy.split("; ") if s.startswith(directive + " ")]
                    self.assertNotIn("/api/store/media/", policy)
                    self.assertEqual("blob:" in " ".join(rules), allowed)
                self.assertEqual(response.headers["Cache-Control"], "no-store")

    async def test_private_range(self):
        async def call(data):
            if data["action"] == "info":
                return {"type": "audio/wav", "size": 4}
            return base64.b64encode(b"RIFF"[data["offset"]:][:data["length"]])

        session = SimpleNamespace(locked=False, call=call, writer=SimpleNamespace(is_closing=lambda: False))
        token = "x" * 32
        self.assertEqual((await self.client.get("/api/store/media/" + token)).status, 404)
        url = "/api/media/" + token
        self.assertEqual((await self.client.get(url, headers={"Origin": "null"})).status, 401)
        with patch.object(gateway, "session_for", AsyncMock(return_value=session)):
            response = await self.client.get(url, headers={"Range": "bytes=0-0"})
            self.assertEqual(response.status, 206)
            self.assertEqual(await response.read(), b"R")
            self.assertEqual(response.headers["Content-Range"], "bytes 0-0/4")
            self.assertNotIn("Access-Control-Allow-Origin", response.headers)
            self.assertEqual(response.headers["Cross-Origin-Resource-Policy"], "same-origin")

    async def test_lock_revokes_media(self):
        session = gateway.Session(None, None, {})
        responses = [{"ok": {"token": "test"}}, {"ok": None}, {"ok": None}]
        with patch.object(gateway, "send", AsyncMock(side_effect=responses)) as send:
            await session.call({"operation": "media", "action": "open"})
            await session.call({"operation": "lock-session"})
            self.assertEqual(send.await_args_list[1].args[2], {"operation": "media", "action": "release", "id": "test"})
            self.assertFalse(session.media_handles)
            with self.assertRaises(gateway.SessionLocked):
                await session.call({"operation": "media", "action": "read", "id": "test"})


if __name__ == "__main__":
    unittest.main()
