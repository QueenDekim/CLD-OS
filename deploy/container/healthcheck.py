import http.client
import json
import os
import ssl
import sys


def healthy():
    # The listener is inside this container. The external TLS certificate may use a different hostname.
    connection = http.client.HTTPSConnection(
        'localhost', int(os.environ['CLD_PORT']), timeout=2, context=ssl._create_unverified_context()
    )
    try:
        connection.request('GET', '/health')
        response = connection.getresponse()
        if response.status != 200:
            return False
        status = json.load(response)
        return status.get('gateway') == 'ok' and status.get('broker_socket') is True
    except (OSError, ValueError, http.client.HTTPException):
        return False
    finally:
        connection.close()


sys.exit(0 if healthy() else 1)
