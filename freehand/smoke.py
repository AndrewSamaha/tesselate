"""Real CLI and Git, with a deterministic Freehand executable in place of model calls."""
import json
import os
import pathlib
import subprocess
import sys
import tempfile

BINARY = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else 'target/debug/tesselate').resolve()
WORKER = '''#!/usr/bin/env python3
import json, os, pathlib, subprocess, sys
assert sys.argv[1:4] == ['--json', '-p', '-']
assert os.environ['TESSELATE_WORKER'] == '1'
assert 'TESSELATE_CREDENTIAL_FILE' not in os.environ
prompt = sys.stdin.read()
assert 'Do not start or control other Tesselate runs' in prompt
with open(os.environ['LAUNCHES'], 'a') as log:
    print(json.dumps({'cwd': os.getcwd(), 'args': sys.argv[4:], 'prompt': prompt}), file=log)
if prompt.startswith('Implement Tesselate'):
    assert 'notes for alpha' in prompt
    pathlib.Path('feature.txt').write_text('reviewed change\\n')
    subprocess.run(['git', 'add', 'feature.txt'], check=True)
    subprocess.run(['git', 'commit', '-qm', 'Feature'], check=True)
    result = 'Implemented the feature.'
elif prompt.startswith('Independent reviewer'):
    assert 'Use shell commands only to read' in prompt
    result = json.dumps({'passed': True, 'summary': 'Reviewed the scoped change.', 'findings': []})
else:
    assert 'Use shell commands only to read' in prompt
    node = prompt.split()[2]
    result = json.dumps({'summary': f'notes for {node}'})
print(json.dumps({'type': 'text', 'text': 'Not the final answer.'}))
if os.environ.get('INCOMPLETE_WORKER') != '1':
    print(json.dumps({'type': 'result', 'status': 'done', 'summary': result}))
'''

with tempfile.TemporaryDirectory(prefix='tess-fh-smoke-') as temp:
    root = pathlib.Path(temp).resolve()
    repo, state, bin_dir, user = (root / name for name in ('repo', 'state', 'bin', 'freehand'))
    bin_dir.mkdir()
    (bin_dir / 'freehand').write_text(WORKER)
    (bin_dir / 'freehand').chmod(0o700)
    launches = root / 'launches.jsonl'
    env = {**os.environ, 'FREEHAND_HOME': str(user), 'TESSELATE_WORKSPACE_ROOT': str(root),
           'LAUNCHES': str(launches), 'PATH': f"{bin_dir}:{os.environ['PATH']}",
           'GIT_AUTHOR_NAME': 'Fixture', 'GIT_AUTHOR_EMAIL': 'fixture@example.invalid',
           'GIT_COMMITTER_NAME': 'Fixture', 'GIT_COMMITTER_EMAIL': 'fixture@example.invalid'}
    for key in ('TESSELATE_WORKER', 'TESSELATE_CREDENTIAL', 'TESSELATE_CREDENTIAL_FILE'):
        env.pop(key, None)
    subprocess.run(['git', 'init', '-qb', 'main', repo], check=True)
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=repo, env=env, text=True).strip()
    (repo / '.tesselate.toml').write_text('[validation]\ncommand = "git show HEAD:feature.txt"\n')
    git('add', '.tesselate.toml')
    git('commit', '-qm', 'Base')
    base = git('rev-parse', 'main')

    def cli(*args, request=None, rc=0):
        cmd = [BINARY, '--state-dir', state, *args]
        if request is not None:
            cmd += ['--request', '-']
        done = subprocess.run(cmd, cwd=repo, env=env, input=json.dumps(request) if request is not None else '',
                              capture_output=True, text=True, timeout=60)
        assert done.returncode == rc, (args, done.returncode, done.stdout, done.stderr)
        return json.loads(done.stdout) if done.stdout else done.stderr

    def node(id, kind, **fields):
        return dict(id=id, kind=kind, role=id, brief=f'Perform the {id} assignment.', **fields)

    installed = cli('install', 'freehand')
    assert installed == cli('install', 'freehand')
    skill = pathlib.Path(installed['skill'])
    assert 'tesselate-workflow' in skill.read_text()
    assert cli('feature', 'templates')['validation_command'] == 'git show HEAD:feature.txt'
    assert cli('feature', 'templates', request={'reference': 'compare@1'})['graph']['format'] == 1
    assert cli('feature', 'status')['runs'] == []
    start = dict(goal='Build a fixture feature', acceptance_criteria='feature.txt is readable',
                 base_branch='main', constraints='No services', model='fixture-default', graph={'format': 1, 'nodes': [
                     node('alpha', 'advisory', model='fixture-special'), node('beta', 'advisory'),
                     node('pick', 'choose', alternatives=['alpha', 'beta'], owner='driver')]})
    preview = cli('feature', 'start', request=start)
    assert preview['status'] == 'awaiting_input' and not launches.exists()
    question = preview['prompts'][0]
    assert base[:12] in question['question'] and 'feature.txt' in question['question']
    start['answers'] = {question['id']: 'yes'}
    assert cli('feature', 'start', request={**start, 'goal': 'Changed goal'})['status'] == 'awaiting_input'
    assert not launches.exists()
    env['INCOMPLETE_WORKER'] = '1'
    failed = cli('feature', 'start', request=start, rc=2)
    del env['INCOMPLETE_WORKER']
    assert 'successful final response' in failed['error'], failed
    ref = {'run_id': failed['run_id']}
    choice = cli('feature', 'resume', request=ref)
    assert choice['waiting']['kind'] == 'driver' and len(choice['results']) == 2
    cli('feature', 'continue', request={**ref, 'decision': 'missing', 'reason': 'No'}, rc=2)
    assert cli('feature', 'continue', request={**ref, 'decision': 'alpha', 'reason': 'Evidence'})['waiting']['kind'] == 'batch'
    paused = cli('feature', 'continue', request={**ref, 'batch': {'format': 1, 'nodes': [
        node('gamma', 'advisory'), node('delta', 'advisory'),
        node('human', 'choose', alternatives=['gamma', 'delta'], owner='human')]}})
    assert paused['status'] == 'awaiting_input' and paused['run_id'] == ref['run_id']
    q = paused['prompts'][0]
    status = cli('feature', 'status', request=ref)
    assert status['waiting']['kind'] == 'human' and 'human' not in status['results']
    assert cli('feature', 'resume', request={**ref, 'answers': {q['id']: q['choices'][0]}})['waiting']['kind'] == 'batch'
    final = cli('feature', 'continue', request={**ref, 'batch': {'format': 1, 'nodes': [
        node('build', 'code', after=['pick', 'human']), node('functional', 'review', subject='build'),
        node('scope', 'review', subject='build')], 'output': 'build'}})
    assert final['phase'] == 'done' and final['validation_passed'] and final['harness'] == 'freehand'
    assert git('rev-parse', 'main') == base
    assert git('show', final['branch'] + ':feature.txt') == 'reviewed change'
    assert not (repo / 'feature.txt').exists()
    workers = [json.loads(line) for line in launches.read_text().splitlines()]
    assert len(workers) == 9 and any(w['args'] == ['--model=fixture-special'] for w in workers)
    assert all(w['cwd'] != str(repo) for w in workers)
    skill.write_text('user edits\n')
    assert 'modified Freehand file' in cli('install', 'freehand', rc=2)
    assert cli('uninstall', 'freehand')['preserved_modified'] == [str(skill)]
    assert skill.read_text() == 'user edits\n'
print('Freehand graph integration passed')
