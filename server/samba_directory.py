"""Browse the active Samba directory using its local, authenticated database."""

from pathlib import Path

FOLDERS = ('ou', 'container')
CLASSES = {'organizationalunit': 'ou', 'container': 'container', 'builtindomain': 'container',
           'computer': 'computer', 'group': 'group', 'user': 'user', 'contact': 'contact'}
ATTRIBUTES = ['name', 'objectClass', 'description', 'sAMAccountName', 'userAccountControl']
EXPRESSION = '(|(objectClass=organizationalUnit)(objectClass=container)(objectClass=builtinDomain)(objectClass=user)(objectClass=group)(objectClass=contact))'
DETAILS = {'displayName': 'Display name', 'sAMAccountName': 'Account', 'userPrincipalName': 'User principal name',
           'description': 'Description', 'mail': 'Email', 'dNSHostName': 'DNS host name', 'whenCreated': 'Created',
           'whenChanged': 'Modified'}


def open_directory(filename='/etc/samba/smb.conf'):
    from samba.auth import system_session
    from samba.param import LoadParm
    from samba.samdb import SamDB

    config = LoadParm()
    config.load(filename)
    if not (Path(config.get('private dir')) / 'sam.ldb').is_file():
        raise ValueError('The Samba AD domain controller has not been configured on this host.')
    return SamDB(session_info=system_session(), lp=config)


def domain_dn(db, value=None):
    import ldb
    root = ldb.Dn(db, db.domain_dn())
    if value in ('', None):
        return root
    if not isinstance(value, str) or len(value) > 2048:
        raise ValueError('Invalid directory path')
    dn = ldb.Dn(db, value)
    if not dn.validate() or (dn != root and not dn.is_child_of(root)):
        raise ValueError('Invalid directory path')
    return dn


def attr(record, name, max_size=250):
    values = record.get(name)
    return values[0].decode(errors='replace')[:max_size] if values else ''


def object_record(raw):
    classes = [item.decode(errors='replace').casefold() for item in raw['objectClass']]
    kind = next((CLASSES[item] for item in reversed(classes) if item in CLASSES), 'object')
    flags = int(attr(raw, 'userAccountControl') or 0)
    return {'dn': str(raw.dn), 'name': attr(raw, 'name'), 'kind': kind, 'description': attr(raw, 'description'),
            'account': attr(raw, 'sAMAccountName'), 'disabled': bool(flags & 2)}


def browse(db, action, payload):
    import ldb
    from samba import dsdb

    root = domain_dn(db)
    dn = domain_dn(db, payload.get('parent'))
    if action == 'directory':
        records = db.search(base=root, scope=ldb.SCOPE_SUBTREE,
                            expression='(|(objectClass=organizationalUnit)(objectClass=container)(objectClass=builtinDomain))',
                            attrs=['name', 'objectClass'])
        tree = []
        for raw in records:
            parent = raw.dn.parent()
            if raw.dn != root and parent is not None:
                node = object_record(raw)
                tree.append({'dn': node['dn'], 'parent': str(parent), 'name': node['name'], 'kind': node['kind']})
        tree.sort(key=lambda item: item['name'].casefold())
        return {'domain': {'dn': str(root), 'name': db.domain_dns_name()}, 'tree': tree[:400]}

    if action == 'directory-properties':
        obj = domain_dn(db, payload.get('object'))
        raw = db.search(base=obj, scope=ldb.SCOPE_BASE, expression=EXPRESSION,
                        attrs=[*ATTRIBUTES, *DETAILS.keys(), 'member', 'memberOf'])[0]
        result = object_record(raw)
        groups = [item.decode(errors='replace')[:500] for item in list(raw.get('memberOf', []))[:60]]
        members = [item.decode(errors='replace')[:500] for item in list(raw.get('member', []))[:60]]
        return {'object': result, 'details': {label: attr(raw, key) for key, label in DETAILS.items()
                                             if attr(raw, key)}, 'groups': groups, 'members': members}

    if action == 'create-ou':
        name = payload.get('name')
        if (not isinstance(name, str) or not 0 < len(name) <= 64 or name != name.strip()
                or any(character in ',+"\\<>;=#' or ord(character) < 32 for character in name)):
            raise ValueError('Enter a valid organisational unit name')
        db.add({'dn': f'OU={name},{dn}', 'objectClass': 'organizationalUnit'})
        return {'text': f'Created {name}'}

    query, offset = payload.get('query', ''), payload.get('offset', 0)
    if not isinstance(query, str) or len(query) > 120 or type(offset) is not int or offset < 0:
        raise ValueError('Invalid directory filter')
    expression = EXPRESSION
    if query.strip():
        term = ldb.binary_encode(query.strip())
        expression = f'(&{EXPRESSION}(|(name=*{term}*)(sAMAccountName=*{term}*)(description=*{term}*)))'
    records = db.search(base=dn, scope=ldb.SCOPE_ONELEVEL, expression=expression, attrs=ATTRIBUTES)
    rows = [object_record(raw) for raw in records]
    rows.sort(key=lambda item: (item['kind'] not in FOLDERS, item['name'].casefold()))
    return {'objects': rows[offset:offset + 80], 'total': len(rows)}


def relative_container(db, value):
    root = domain_dn(db)
    dn = domain_dn(db, value)
    if dn == root:
        return None
    dn.remove_base_components(len(root))
    return str(dn)
