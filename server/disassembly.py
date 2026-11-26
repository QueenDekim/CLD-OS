"""Keep a pageable objdump listing and its exact symbol offsets."""

import os
import re
import time


LABEL = re.compile(rb'^([0-9a-fA-F]+) <(.+)>:\s*$')
INSTRUCTION = re.compile(rb'^\s*([0-9a-fA-F]+):')
SECTION = b'Disassembly of section '


class Listing:
    def __init__(self, output):
        self.output = output
        self.total = os.fstat(output.fileno()).st_size
        self.touched = time.monotonic()
        self.functions = []
        self.output.seek(0)
        section = ''
        offset = 0
        for line in self.output:
            if line.startswith(SECTION):
                section = line[len(SECTION):].rstrip(b':\r\n').decode(errors='replace')
            elif match := LABEL.fullmatch(line):
                self.functions.append({'address': f'{int(match[1], 16):x}', 'name': match[2][:1024].decode(errors='replace'),
                                       'section': section, 'offset': offset})
            offset += len(line)

    def close(self):
        self.output.close()

    def symbols(self, query, offset):
        if not isinstance(query, str) or len(query) > 160 or type(offset) is not int or not 0 <= offset <= len(self.functions):
            raise ValueError('Некорректный поиск по символам')
        query = query.strip().casefold().removeprefix('0x')
        matching = [symbol for symbol in self.functions if query in symbol['name'].casefold() or query in symbol['address']]
        return {'symbols': matching[offset:offset + 80], 'symbolTotal': len(matching)}

    def at_address(self, address):
        if not isinstance(address, str) or not re.fullmatch(r'(?:0[xX])?[0-9a-fA-F]{1,16}', address):
            raise ValueError('Некорректный шестнадцатеричный адрес')
        number = int(address, 16)
        self.output.seek(0)
        offset = 0
        for line in self.output:
            if (match := INSTRUCTION.match(line)) and int(match[1], 16) == number:
                return offset, f'{number:x}'
            offset += len(line)
        raise ValueError('По этому адресу нет инструкции')

    def page(self, identifier, offset):
        if type(offset) is not int or not 0 <= offset <= self.total:
            raise ValueError('Недопустимое смещение')
        text = os.pread(self.output.fileno(), 48 * 1024, offset)
        if offset + len(text) < self.total and (end := text.rfind(b'\n')) >= 0:
            text = text[:end + 1]
        following = offset + len(text)
        return {'text': text.decode(errors='replace'), 'listing': identifier, 'offset': offset,
                'next': following if following < self.total else None, 'end': following, 'total': self.total}
