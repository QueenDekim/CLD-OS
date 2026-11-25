"""Encode the session's 20 ms stereo blocks using the distribution's libopus."""

import ctypes as C


class Opus:
    def __init__(self):
        library = C.CDLL('libopus.so.0')
        library.opus_encoder_create.argtypes = (C.c_int32, C.c_int, C.c_int, C.POINTER(C.c_int))
        library.opus_encoder_create.restype = C.c_void_p
        library.opus_encode.argtypes = (C.c_void_p, C.c_char_p, C.c_int, C.c_char_p, C.c_int32)
        library.opus_encode.restype = C.c_int32
        library.opus_encoder_ctl.argtypes = (C.c_void_p, C.c_int)
        library.opus_encoder_destroy.argtypes = (C.c_void_p,)
        library.opus_encoder_destroy.restype = None
        error = C.c_int()
        self.library = library
        self.state = library.opus_encoder_create(48000, 2, 2049, C.byref(error))
        if not self.state:
            raise RuntimeError(f'Opus initialization failed: {error.value}')
        library.opus_encoder_ctl(self.state, 4002, C.c_int(80000))  # OPUS_SET_BITRATE
        self.packet = C.create_string_buffer(1275)

    def encode(self, block):
        length = self.library.opus_encode(self.state, block, 960, self.packet, len(self.packet))
        if length < 0:
            raise RuntimeError(f'Opus encoding failed: {length}')
        return self.packet.raw[:length]

    def reset(self):
        self.library.opus_encoder_ctl(self.state, 4028)  # OPUS_RESET_STATE

    def close(self):
        self.library.opus_encoder_destroy(self.state)
