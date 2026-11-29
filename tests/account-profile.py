"""Exercise account appearance and password changes using disposable Linux users."""

import asyncio
import base64
from io import BytesIO
import os
import secrets

from PIL import Image

from smoke import BASE, SSL, client_session


async def main():
    async with client_session() as first, client_session() as second:
        first_user = os.environ['CLD_SMOKE_A']
        second_user = os.environ['CLD_SMOKE_B']
        password = os.environ['CLD_SMOKE_PASSWORD']

        async def post(client, endpoint, payload, status=200):
            async with client.post(BASE + endpoint, json=payload, ssl=SSL) as response:
                assert response.status == status, (endpoint, response.status)
                return await response.json() if status == 200 else None

        async def login(client, username, credential, status=200):
            return await post(client, '/api/login', {'username': username, 'password': credential}, status)

        async def profile(client, action, status=200, **fields):
            return await post(client, '/api/rpc', {'operation': 'profile', 'action': action, **fields}, status)

        assert (await login(first, first_user, password))['username'] == first_user
        original_second = await login(second, second_user, password)
        photo = BytesIO()
        Image.new('RGB', (256, 200), 'navy').save(photo, 'PNG')
        saved = await profile(first, 'save', username=second_user, displayName='Profile smoke test',
                              picture={'image': base64.b64encode(photo.getvalue()).decode('ascii')})
        assert saved['displayName'] == 'Profile smoke test' and saved['customAvatar']
        with Image.open(BytesIO(base64.b64decode(saved['avatar'].split(',')[1]))) as thumbnail:
            assert max(thumbnail.size) == 128
        async with first.get(BASE + '/api/me', ssl=SSL) as response:
            assert (await response.json())['displayName'] == saved['displayName']
        assert (await profile(second, 'get'))['displayName'] == original_second['displayName']
        first_rating = await profile(first, 'rating-id')
        second_rating = await profile(second, 'rating-id')
        await profile(second, 'save', displayName=saved['displayName'])
        assert first_rating != second_rating
        assert await profile(second, 'rating-id') == second_rating
        assert not (await profile(first, 'save', displayName='', picture=None))['customAvatar']
        assert await profile(first, 'rating-id') == first_rating

        new_password = secrets.token_urlsafe(32)
        await profile(first, 'password', 400, currentPassword='invalid password', newPassword=new_password)
        assert (await login(first, first_user, password))['username'] == first_user
        await asyncio.sleep(5)
        await profile(first, 'password', username=second_user, currentPassword=password, newPassword=new_password)
        await post(first, '/api/logout', {})
        await login(first, first_user, password, 401)
        assert (await login(first, first_user, new_password))['username'] == first_user
        assert (await login(second, second_user, password))['username'] == second_user
        print('Profile save, avatar resize and reset, account isolation, and real PAM password change passed.')


if __name__ == '__main__':
    asyncio.run(main())
