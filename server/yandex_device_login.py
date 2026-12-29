"""Yandex OAuth Device Flow with the public Music client used by ya-passport-auth."""

from dataclasses import dataclass
import re
import secrets
import time
from urllib.parse import urlsplit

from aiohttp import ClientSession, ClientTimeout, web

# Public Music application identifiers published by ya-passport-auth (MIT).
MUSIC_CLIENT = {
    'client_id': '23cabbbdc6cd418abb4b39c32c41195d',
    'client_secret': '53bc75238f0c4d08a118e51fe9203300',
}
OAUTH = 'https://oauth.yandex.ru'
MUSIC_SCOPES = 'music:content music:read music:write'
PUBLIC_URLS = {'https://ya.ru/device', f'{OAUTH}/device', 'https://oauth.yandex.com/device'}


async def oauth(path, payload):
    async with ClientSession(timeout=ClientTimeout(total=10)) as client:
        async with client.post(OAUTH + path, data=payload, allow_redirects=False) as response:
            if response.status >= 500 or response.status == 429:
                raise web.HTTPBadGateway(text='Yandex sign-in is unavailable')
            try:
                result = await response.json(content_type=None)
            except ValueError:
                raise web.HTTPBadGateway(text='Yandex sign-in returned an invalid response') from None
    if not isinstance(result, dict):
        raise web.HTTPBadGateway(text='Yandex sign-in returned an invalid response')
    return result


def tokens(result, previous_refresh=None):
    token = result.get('access_token')
    if not isinstance(token, str) or not re.fullmatch(r'[A-Za-z0-9._~+/-]{12,2048}={0,2}', token):
        raise web.HTTPBadGateway(text='Yandex sign-in did not return a Music token')
    refresh = result.get('refresh_token', previous_refresh)
    if not isinstance(refresh, str) or len(refresh) > 2048:
        refresh = None
    duration = result.get('expires_in')
    return {'token': token, 'refresh': refresh,
            'expires': time.time() + duration if type(duration) is int and duration > 0 else None}


async def refresh_tokens(refresh):
    reply = await oauth('/token', {**MUSIC_CLIENT, 'grant_type': 'refresh_token', 'refresh_token': refresh})
    if reply.get('error') in ('invalid_grant', 'invalid_token'):
        return None
    return tokens(reply, refresh)


@dataclass
class DeviceLogin:
    code: str
    user_code: str
    url: str
    expires: float
    interval: int
    next_poll: float

    @classmethod
    async def start(cls):
        reply = await oauth('/device/code', {
            'client_id': MUSIC_CLIENT['client_id'],
            'device_id': secrets.token_hex(16),
            'device_name': 'Yandex.Music 95',
            'scope': MUSIC_SCOPES,
        })
        code, displayed, url = (reply.get(key) for key in ('device_code', 'user_code', 'verification_url'))
        if (not isinstance(code, str) or not 1 <= len(code) <= 1024 or not isinstance(displayed, str)
                or not re.fullmatch(r'[A-Za-z0-9-]{1,24}', displayed)
                or not isinstance(url, str) or urlsplit(url).geturl().rstrip('/') not in PUBLIC_URLS):
            raise web.HTTPBadGateway(text='Yandex sign-in did not issue a device code')
        expires, interval = reply.get('expires_in'), reply.get('interval')
        if type(expires) is not int or type(interval) is not int or expires <= 0:
            raise web.HTTPBadGateway(text='Yandex sign-in did not issue a valid deadline')
        start = time.monotonic()
        interval = max(3, min(interval, 60))
        return cls(code, displayed, url, start + min(expires, 900), interval, start + interval)

    def public(self):
        return {'pending': True, 'code': self.user_code, 'url': self.url, 'interval': self.interval}

    async def poll(self):
        now = time.monotonic()
        if now >= self.expires:
            raise web.HTTPBadRequest(text='Yandex sign-in code expired')
        if now < self.next_poll:
            return None
        self.next_poll = now + self.interval
        reply = await oauth('/token', {**MUSIC_CLIENT, 'grant_type': 'device_code', 'code': self.code})
        error = reply.get('error')
        if error == 'authorization_pending':
            return None
        if error == 'slow_down':
            self.interval = min(60, self.interval + 5)
            self.next_poll = time.monotonic() + self.interval
            return None
        if error == 'expired_token':
            raise web.HTTPBadRequest(text='Yandex sign-in code expired')
        if error in ('access_denied', 'authorization_declined'):
            raise web.HTTPBadRequest(text='Yandex sign-in was declined')
        return tokens(reply)
