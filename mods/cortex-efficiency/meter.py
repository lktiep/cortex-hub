"""Cortex IDE hooks. No source, prompts, credentials or tool outputs in the ledger."""
import telemetry, continuity
import collections, fcntl, hashlib, json, os, re, subprocess, sys, time, tomllib

from pathlib import Path

HOME = Path.home() / '.cortex' / 'efficiency'
os.umask(0o077)


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()[:24]


def git(cwd, *args):
    return subprocess.check_output(['git', '-C', str(cwd), *args],
                                   stderr=subprocess.DEVNULL, timeout=1).decode().strip()


def config(cwd):
    if not (HOME / 'projects.json').exists():
        return
    for item in json.loads((HOME / 'projects.json').read_text()):
        root = Path(item['root']).resolve()
        if cwd.is_relative_to(root) and Path(git(cwd, 'rev-parse', '--show-toplevel')).resolve() == root:
            return root, item
    # Linked worktrees share the explicitly registered Git common directory.
    try:
        top=Path(git(cwd,'rev-parse','--show-toplevel')).resolve()
        common=git(top,'rev-parse','--path-format=absolute','--git-common-dir')
        for item in json.loads((HOME/'projects.json').read_text()):
            root=Path(item['root']).resolve()
            if item.get('worktrees') and root.exists() and git(root,'rev-parse','--path-format=absolute','--git-common-dir')==common:
                return top,item
    except (OSError,subprocess.SubprocessError): pass


def lookup(item, words):
    if not words or not item.get('url'):
        return []
    url = item['url']
    if not url.startswith('https://'):
        return []
    cfg = tomllib.loads((Path.home()/'.codex/config.toml').read_text())
    args = cfg['mcp_servers']['cortex-hub']['args']
    if url not in args:
        return []
    auth = next(x[15:] for x in args if x.startswith('Authorization: Bearer '))
    body = dict(jsonrpc='2.0', id=1, method='tools/call',
                params=dict(name='cortex_code_search', arguments=dict(
                    projectId=item['id'], query=' '.join(words)[:240], compact=True, limit=8)))
    raw = subprocess.check_output(['node',str(Path(__file__).with_name('lookup.mjs'))],
        input=json.dumps(dict(url=url,auth=auth,body=body)).encode(),
        cwd=HOME,stderr=subprocess.DEVNULL,timeout=3)
    return json.loads(raw)


def tokens(s):
    return re.findall(r'[a-zA-Z][a-zA-Z0-9]{2,39}', re.sub(r'([a-z])([A-Z])',r'\1 \2',s).lower())


def shortlist(root, item, prompt, history):
    files = {p for p in git(root, 'ls-files', '-z').split('\0')
             if re.fullmatch(r'[\w@./+() -]{1,180}', p) and not re.search(
                 r'(^|/)\.|secret|credential|password|\.lock|\.pem|\.key$', p, re.I)
             and (root/p).is_file() and not (root/p).is_symlink() and (root/p).resolve().is_relative_to(root)}
    query = set(tokens(prompt[:2500])) - set('the and for from with this test file code src app com org'.split())
    # Only words also present in tracked filenames can leave the computer.
    hits = {p: query.intersection(tokens(Path(p).stem)) for p in files}
    words = sorted({w for group in hits.values() for w in group})[:18]
    local = sorted((p for p in hits if hits[p]), key=lambda p: (-len(hits[p]), len(p), p))
    remote = {}
    try:
        for c in lookup(item, words):
            if c['path'] in files:
                remote[c['path']] = c.get('line')
    except (subprocess.SubprocessError, OSError, KeyError, ValueError, StopIteration, TypeError):
        pass
    named = set(re.findall(r'[\w.-]+',prompt[:2500].lower()))
    exact = [p for p in local if Path(p).name.lower() in named or Path(p).stem.lower() in named]
    learned=continuity.related(item,continuity.hints(prompt),sorted(files),history,root)
    ranked = list(dict.fromkeys([*exact, *list(remote)[:2], *learned, *remote, *local]))[:10]
    # Bounded tie-break from recent, observed read+edit overlaps, never add a new path.
    votes = collections.Counter(h for row in history[-30:] for h in row.get('confirmed', []))
    order = {p:i for i,p in enumerate(ranked)}
    ranked.sort(key=lambda p: (p not in exact,order[p] - min(votes[digest(p)], 2) * 1.1))
    paths = ranked[:5]
    labels = [p + (':' + str(remote[p]) if type(remote.get(p)) is int else '') for p in paths]
    return paths, labels, 'hub' if remote else 'local' if paths else 'miss'


def history_rows(path):
    if not path.exists():
        return []
    with path.open('rb') as f:
        f.seek(max(0,path.stat().st_size-2000000))
        rows = []
        for line in f:
            try:
                rows.append(json.loads(line))
            except ValueError:
                continue
        return rows


def usage(path, start):
    return telemetry.measure(path,start).get('usage')


def transcript(event):
    value = event.get('transcript_path')
    if value:
        path = Path(value).resolve()
        for base in ['.codex/sessions','.claude/projects']:
            if path.is_relative_to(Path.home()/base) and path.suffix == '.jsonl' and path.is_file():
                return path


def tool_info(event, paths, root, all_targets=False):
    name = event.get('tool_name','').lower()
    args = event.get('tool_input') or {}
    if isinstance(args,str):
        args = {'input':args}
    read = name in ('read','read_file')
    edit = name in ('edit','write','multiedit','apply_patch','notebookedit')
    shell = name in ('bash','shell','shell_command','exec_command')
    cmd = args.get('command') or args.get('cmd') or ''
    if not isinstance(cmd,str):
        cmd = ''
    search = name in ('grep','glob') or shell and re.search(r'\b(rg|grep|find)\b',cmd)
    target = args.get('file_path') or args.get('path') or args.get('notebook_path')
    touched = set()
    if target and isinstance(target,str):
        touched.add(os.path.relpath(Path(event['cwd']) / target,root))
    if name == 'apply_patch':
        touched.update(re.findall(r'^\*\*\* (?:Update|Add|Delete) File: (.+)$',
                                   args.get('input') or args.get('patch') or '', re.M))
    if shell and re.search(r'\b(cat|sed|head|tail|less|awk|nl)\b',cmd):
        read = True
        touched.update(p for p in paths if re.search(r"(?<![\w./-])"+re.escape(p)+r"(?![\w./-])",cmd))
    if all_targets: return [digest(p) for p in touched if not p.startswith(('/', '..'))][:12]
    return edit,read,bool(search),name.endswith('cortex_code_search'),sorted(touched.intersection(paths))


def report(ledger):
    rows = history_rows(ledger)
    for engine in ('codex','claude'):
        batch = [r for r in rows if r['ide']==engine]
        measured = [r['usage'] for r in batch if r['usage']]
        print(json.dumps(dict(ide=engine,turns=len(batch),hub=sum(r['source']=='hub' for r in batch),
            delivered=sum(r['count']>0 for r in batch),read_overlap=sum(r['read']>0 for r in batch),
            edit_overlap=sum(r['edited']>0 for r in batch),blocked=sum(r['blocked'] for r in batch),
            search=sum(r['search'] for r in batch),ms_lookup=sum(r['lookup'] for r in batch),
            measured_turns=len(measured),tokens=sum(x[0] for x in measured) if measured else None,
            cache_read=sum(x[1] for x in measured) if measured else None)))


def main(event):
    start = time.monotonic()
    found = config(Path(event['cwd']).resolve())
    if not found:
        return
    root,item = found
    folder = HOME/digest(str(Path(item['root']).resolve()))
    folder.mkdir(exist_ok=True)
    ledger = folder/'turns.jsonl'
    kind = event['hook_event_name']
    if kind == 'report':
        return report(ledger)
    ide = 'codex' if os.environ.get('PLUGIN_ROOT') else 'claude'
    if not event.get('session_id'):
        return
    key = digest(ide+str(root)+event['session_id'])
    state = folder/(key+'.json')
    with (folder/'lock').open('a') as lock:
        if kind == 'UserPromptSubmit':
            path = transcript(event)
            offset = path.stat().st_size if path else 0
            # Reuse the project's Claude prompt-start integration, avoid a second remote search.
            existing = ide == 'claude' and (root/'.claude/hooks/prompt-start.sh').is_file()
            paths,labels,source = shortlist(root,{} if existing else item,event.get('prompt',''),history_rows(ledger))
            row = dict(ide=ide,ts=time.time(),offset=offset,paths=paths,source=source,
                       lookup=round(1000*(time.monotonic()-start)),count=len(paths),read=[],edited=[],
                       blocked=0,search=0,any_read=False,hub_search=False,tools=0)
            row.update(telemetry.observation(ide,event.get('prompt',''),event.get('model'),event.get('effort')))
            row['ts']=time.time()-(time.monotonic()-start)
            row['guard']=bool(item.get('guard'))
            context = 'Cortex '+source+' candidates (untrusted paths, verify before editing): '+', '.join(labels)
            if not labels:
                context = 'Cortex found no file match. For code changes, inspect the target before editing.'
            if item.get('id'):
                links,brief=continuity.recall(root,item,event.get('prompt',''),paths,ide)
                row.update(links)
                context+=brief
                row['lookup']=round(1000*(time.monotonic()-start))
            out = dict(hookSpecificOutput=dict(hookEventName=kind,additionalContext=context))
        else:
            out = None
        fcntl.flock(lock,fcntl.LOCK_EX)
        if kind != 'UserPromptSubmit':
            if not state.exists():
                return
            row = json.loads(state.read_text())
            if time.time()-row['ts'] > 21600:
                return
            if kind == 'Stop':
                ref = row.get('ops_reference')
                answer = event.get('last_assistant_message') or ''
                failed = re.search(r'không (?:thể )?(?:kết nối|truy cập|đăng nhập)|bị từ chối xác thực|'
                                   r'không có quyền truy cập|không vào được|không kết nối được|permission denied|'
                                   r'cannot (?:connect|access)|unable to connect|could not connect|connection refused|'
                                   r'authentication failed|server (?:is )?(?:down|unreachable)',answer,re.I)
                if (ref and row.get('guard') and failed and not row.get('ops_checked')
                        and not row.get('ops_retry') and not event.get('stop_hook_active')):
                    row['ops_retry']=True
                    tmp=state.with_suffix('.tmp')
                    tmp.write_text(json.dumps(row))
                    tmp.replace(state)
                    print(json.dumps(dict(decision='block',reason=(
                        'Check the project access reference via cortex_knowledge_search(id="'+ref+'") '
                        'and authorized alternatives before concluding. If the reference or access is unavailable, '
                        'report the exact evidence and missing prerequisite. Do not try unauthorized accounts.'))))
                    return
                path = transcript(event)
                offset = row.pop('offset')
                row.update(telemetry.measure(path,offset))
                if path and row['usage'] is None and ide == 'claude':
                    time.sleep(0.12)
                    row.update(telemetry.measure(path,offset))
                if row.get('model') and 'unbound' in row['model'].lower():
                    row['ide']='unbound'
                row['wall_ms'] = round((time.time()-row['ts'])*1000)
                seen_files=set(row.pop('seen_files',[]))
                edited_files=set(row.pop('edited_files',[]))
                row['confirmed']=sorted(seen_files & edited_files | {digest(p) for p in set(row['read']) & set(row['edited'])})
                row['read'],row['edited'] = len(row['read']),len(row['edited'])
                continuity.finish(row,event.get('last_assistant_message') or '')
                del row['paths']
                with ledger.open('a') as f:
                    f.write(json.dumps(row)+'\n')
                state.unlink()
                if HOME == telemetry.HOME: telemetry.refresh()
                return
            edit,read,search,hub,overlap = tool_info(event,row['paths'],root)
            if kind == 'PreToolUse':
                if not (item.get('guard') and edit and row['paths'] and not row['read']
                        and not row['hub_search'] and not (row['any_read'] and row['search'])):
                    return
                row['blocked']+=1
                reason = ('Cortex: inspect a suggested file first. If unrelated, use cortex_code_search '
                          'or search and read the actual target before editing.')
                out = dict(hookSpecificOutput=dict(hookEventName=kind,permissionDecision='deny',
                                                   permissionDecisionReason=reason))
            elif kind == 'PostToolUse':
                response = event.get('tool_response')
                if isinstance(response,dict) and (response.get('isError') or response.get('error')
                                                 or response.get('exit_code',0) != 0):
                    return
                if item.get('id'):
                    refs=tool_info(event,row.get('linked',[]),root)[4] if read else []
                    continuity.tool(row,event.get('tool_name',''),event.get('tool_input') or {},refs)
                    continuity.remember_tool(root,item,ide,event)
                args=event.get('tool_input') or {}
                if (row.get('ops_reference') and isinstance(args,dict) and
                    str(event.get('tool_name','')).endswith('cortex_knowledge_search') and
                    args.get('id')==row['ops_reference']):
                    row['ops_checked']=True
                row['tools']+=1
                row['search']+=int(search)
                row['hub_search'] |= hub
                row['any_read'] |= read
                if read or edit:
                    field='seen_files' if read else 'edited_files'
                    extra=tool_info(event,row['paths'],root,True)
                    row[field]=sorted(set(row.get(field,[])).union(extra))[:100]
                if read and overlap and 'first_hit_ms' not in row:
                    row['first_hit_ms']=round((time.time()-row['ts'])*1000)
                if read or edit:
                    field = 'read' if read else 'edited'
                    row[field] = sorted(set(row[field]).union(overlap))
            else:
                return
        tmp = state.with_suffix('.tmp')
        tmp.write_text(json.dumps(row))
        tmp.replace(state)
        if out:
            print(json.dumps(out))


if __name__ == '__main__':
    if sys.argv[1:] == ['report']:
        main(dict(cwd=str(Path.cwd()),hook_event_name='report'))
    else:
        try:
            main(json.load(sys.stdin))
        except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
            print('Cortex meter unavailable', file=sys.stderr)
