"""Register the two test VPKs as inactive local downloads in the current DMM profile."""
from pathlib import Path
from datetime import datetime, timezone
import json
import os
import shutil
import tempfile
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
APP = 'dev.stormix.deadlock-mod-manager'
PACKAGES = [
    ('local-909344ea-b7a5-4bc4-8408-f1b4a1516913','Counter Items Lite 6913','Counter-Items-Lite-6913.vpk'),
    ('local-80f23b5f-3692-49e3-9eb3-76dc74f66913','Counter Items Full 0.7.0 6913','Counter-Items-0.7.0-test.vpk'),
]

def install(config, mods):
    original = config.read_bytes()
    outer = json.loads(original)
    inner = json.loads(outer['local-config'])
    state = inner['state']
    profile = state['profiles'][state['activeProfileId']]
    lists = [state['localMods'],profile['mods']]
    template = next(m for m in lists[0] if m.get('remoteUrl')=='local://manual'
                    and m['name'].startswith('Counter Items') and m['status']=='downloaded')
    if not mods.is_dir():
        raise RuntimeError('DMM mods folder not found')
    now = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
    pending = []
    for key,name,filename in PACKAGES:
        source = ROOT/'mod'/'dist'/filename
        if source.read_bytes()[:4] != bytes.fromhex('3412aa55'):
            raise RuntimeError('Invalid VPK: '+filename)
        dest = mods/key
        if dest.exists():
            if (dest/'files'/(name+'.vpk')).read_bytes()!=source.read_bytes():
                raise RuntimeError('Different version already exists: '+name)
        else:
            pending.append((key,name,source))
        svg = ('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360">'
               '<rect width="640" height="360" fill="#192831"/><text x="320" y="185" '
               'text-anchor="middle" fill="#e1cf9e" font-size="32">'+name+'</text></svg>')
        for entries in lists:
            existing = next((m for m in entries if m['id']==key),None)
            if existing:
                if existing['name']!=name:
                    raise RuntimeError('DMM identifier conflict')
                continue
            row = dict(template,id=key,remoteId=key,name=name,images=['data:image/svg+xml;utf8,'+quote(svg,safe='')],
                       createdAt=now,updatedAt=now,remoteAddedAt=now,remoteUpdatedAt=now,downloadedAt=now,
                       installedVpks=[],missingVpks=[],status='downloaded')
            entries.append(row)
    if not pending and inner==json.loads(outer['local-config']):
        print('Already registered in',profile['name'])
        return
    outer['local-config']=json.dumps(inner,ensure_ascii=False,separators=(',',':'))
    updated=json.dumps(outer,ensure_ascii=False,indent=2).encode()
    assert json.loads(json.loads(updated)['local-config'])==inner
    backup=config.with_name('state-before-counter-'+datetime.now().strftime('%Y%m%d-%H%M%S-%f')+'.json')
    with backup.open('xb') as f:
        f.write(original)
    print('DMM backup:',backup)
    created=[]
    try:
        for key,name,source in pending:
            dest=mods/key
            dest.mkdir()
            created.append(dest)
            (dest/'files').mkdir()
            target=dest/'files'/(name+'.vpk')
            shutil.copyfile(source,target)
            if source.read_bytes()!=target.read_bytes():
                raise RuntimeError('VPK verification failed')
            row=next(m for m in lists[0] if m['id']==key)
            from urllib.parse import unquote
            (dest/'preview.svg').write_text(unquote(row['images'][0].split(',',1)[1]),encoding='utf8')
            metadata=dict(id=key,kind='local',name=name,author=row['author'],link=None,description=None,
                          category=row['category'],createdAt=now,preview='preview.svg',imageUrl=None,
                          installSource=None,_schema=1)
            (dest/'metadata.json').write_text(json.dumps(metadata,indent=2),encoding='utf8')
        with tempfile.NamedTemporaryFile(dir=config.parent,delete=False) as f:
            f.write(updated)
            temp=Path(f.name)
        try:
            if original!=config.read_bytes():
                raise RuntimeError('DMM changed its settings. Close it and retry.')
            temp.replace(config)
        finally:
            temp.unlink(missing_ok=True)
    except Exception:
        for folder in created:
            for file in [folder/'metadata.json',folder/'preview.svg',folder/'files'/(dict((k,n) for k,n,_ in pending)[folder.name]+'.vpk')]:
                file.unlink(missing_ok=True)
            if (folder/'files').is_dir():
                (folder/'files').rmdir()
            folder.rmdir()
        raise
    print('Registered Lite and Full in',profile['name'],'- enable only one.')

if __name__=='__main__':
    install(Path(os.environ['APPDATA'])/APP/'state.json',Path(os.environ['LOCALAPPDATA'])/APP/'mods')
