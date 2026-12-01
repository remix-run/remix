import json
import os
from pathlib import Path
import subprocess
import threading
import time

root = Path(os.environ['RUNNER_TEMP']) / 'spring-clock-ci'
root.mkdir(parents=True, exist_ok=True)
source = Path('docs/ui/app/examples/animation/spring/iterator.example.test.browser.tsx')
candidate = source.read_bytes()
baseline = subprocess.check_output(['git', 'show', os.environ['BASE_SHA'] + ':' + str(source)])
batch = int(os.environ['BATCH'])
stop = threading.Event()
ready = threading.Event()
loads = []
results = []


def workload():
    attempt = 0
    while not stop.is_set():
        attempt += 1
        path = root / f'interactions-{attempt}.log'
        started = time.time()
        env = dict(os.environ, DEBUG='pw:api')
        command = ['pnpm', '--filter', '@remix-run/ui', 'test',
                   'src/test/dialog.test.e2e.ts', 'src/test/focus-portal.test.e2e.ts',
                   '--project', 'webkit', '--quiet']
        with path.open('w') as output:
            process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                       text=True, env=env)
            for line in process.stdout:
                output.write(line)
                output.flush()
                if 'pw:api' in line and any(signal in line for signal in
                    ['click started', 'press started', 'goto started']):
                    ready.set()
            status = process.wait()
        loads.append(dict(attempt=attempt, exit_code=status, started=started,
                          ended=time.time(), log=path.name))
        print(f'Interaction workload {attempt}: exit {status}', flush=True)
        if status and not ready.is_set():
            break


thread = threading.Thread(target=workload)
thread.start()
try:
    if not ready.wait(90):
        raise RuntimeError('Interaction workload did not reach a browser action within 90 seconds')
    for repetition in range(1, 9):
        variants = ['baseline', 'candidate'] if (batch + repetition) % 2 == 0 else ['candidate', 'baseline']
        for variant in variants:
            source.write_bytes(baseline if variant == 'baseline' else candidate)
            path = root / f'{repetition:02}-{variant}.log'
            started = time.time()
            with path.open('w') as output:
                status = subprocess.run(['pnpm', '--filter', 'remix-ui-docs', 'test', str(source).removeprefix('docs/ui/'),
                                         '--project', 'webkit', '--quiet'],
                                        stdout=output, stderr=subprocess.STDOUT).returncode
            results.append(dict(variant=variant, repetition=repetition, exit_code=status,
                                started=started, ended=time.time(), log=path.name))
            print(f'{variant} repetition {repetition}: exit {status}', flush=True)
finally:
    source.write_bytes(candidate)
    stop.set()
    thread.join()
    summary = dict(base_sha=os.environ['BASE_SHA'], candidate_sha=os.environ['GITHUB_SHA'],
                   batch=batch, comparisons=results, interactions=loads)
    (root / 'comparison.json').write_text(json.dumps(summary, indent=2))

if any(result['exit_code'] for result in results if result['variant'] == 'candidate'):
    raise SystemExit('Candidate failed at least one comparison')
if any(result['exit_code'] for result in loads):
    raise SystemExit('Interaction workload failed; inspect its logs separately')
if len(results) != 16:
    raise SystemExit('Not all comparisons ran')
