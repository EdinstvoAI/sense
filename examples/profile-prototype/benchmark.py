"""Проверки и измерения браузерного прототипа Sense. Результат — JSONL."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from importlib.metadata import version
import json
from math import isfinite
from pathlib import Path
import platform
import sys
from threading import Thread
from time import monotonic

from playwright.sync_api import Error as BrowserError, sync_playwright


VIEWPORTS = {
    'desktop': (1024, 800, 1),
    'phone-dpr2': (390, 844, 2),
    'phone-dpr3': (430, 932, 3),
}
ZERO = {'contexts': 0, 'fields': 0, 'nodes': 0, 'frameRequests': 0}


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, _format, *args):
        pass


def emit(**record):
    print(json.dumps(record, ensure_ascii=False, allow_nan=False), flush=True)


def report(page):
    return page.evaluate('window.profileProbe.report()')


def resources(page):
    return page.evaluate('window.profileProbe.resources()')


def wait_state(page, message):
    page.wait_for_function("(message) => document.querySelector('#status').value === message", arg=message, polling=50)


def start(page, method=0, quality='full'):
    page.bring_to_front()
    page.select_option('#method', str(method))
    page.select_option('#quality', quality)
    page.click('#start')
    page.wait_for_function('window.profileProbe.report()?.frames >= 12 || !document.querySelector("#start").disabled', polling=50)
    summary = report(page)
    assert summary and summary['frames'] >= 12, page.locator('#status').evaluate('(output) => output.value')


def stop(page):
    page.click('#stop')
    wait_state(page, 'Остановлено.')
    assert resources(page) == ZERO, 'После остановки остались ресурсы прототипа'


def audio_after(page, time):
    page.wait_for_function('(time) => window.profileProbe.report()?.lastAudio?.time >= time', arg=time, polling=50)
    return report(page)['lastAudio']


def moving_audio(first, second):
    a, b = first['controls'], second['controls']
    assert max(abs(a[name] - b[name]) for name in a) > 1e-4, 'Аудиотраектория перестала меняться'


def validate_trajectory(summary):
    assert summary['issue'] is None, summary['issue']
    assert summary['audio'] == 'running', 'Аудиоконтекст не работает'
    assert summary['audioChecks'] > 5, 'Мало наблюдений аудиотраектории'
    assert summary['maxControlError'] < 1e-8, 'Траектории обоих выходов расходятся на общей шкале'
    assert summary['audibleSamples'] > 0, 'Анализатор не обнаружил сигнал'


def exercise_session(page):
    start(page)
    before_pixels = page.locator('canvas').screenshot()
    first = audio_after(page, 0.2)
    moving_audio(first, audio_after(page, first['time'] + 0.25))
    before = page.evaluate('window.profileProbe.setRenderingHeld(true)')
    page.wait_for_function('''({ frames, time }) => {
      const report = window.profileProbe.report();
      return report.skippedFrames >= frames + 12 && report.lastAudio?.time >= time + 0.1;
    }''', arg={'frames': before['skippedFrames'], 'time': before['lastAudio']['time']}, polling=50)
    skipped = report(page)
    assert skipped['frames'] == before['frames'], 'Графика рисовала кадры во время остановки отрисовки'
    assert skipped['audioChecks'] > before['audioChecks'], 'Звук остановился на пропущенных кадрах'
    page.evaluate('window.profileProbe.setRenderingHeld(false)')
    page.click('#update')
    page.wait_for_function('window.profileProbe.report()?.updates === 1', polling=50)
    first_after = audio_after(page, report(page)['productionTime'] + 0.08)
    moving_audio(first_after, audio_after(page, first_after['time'] + 0.25))
    after = report(page)
    assert after['frames'] > skipped['frames'] and after['activeEnergy'] > before['activeEnergy']
    validate_trajectory(after)
    assert page.locator('canvas').screenshot() != before_pixels, 'Кадры сцены не изменились'
    after['pixelsChanged'] = True
    stop(page)
    return after


def check_matrix_session(context, url):
    page = context.new_page()
    page.add_init_script('''(() => {
      const prototype = WebGL2RenderingContext.prototype;
      const locate = prototype.getUniformLocation;
      const write = prototype.uniform1f;
      const names = new WeakMap();
      window.matrixUniforms = {};
      prototype.getUniformLocation = function (program, name) {
        const location = locate.call(this, program, name);
        if (location) names.set(location, name);
        return location;
      };
      prototype.uniform1f = function (location, value) {
        const name = names.get(location);
        if (name) window.matrixUniforms[name] = value;
        return write.call(this, location, value);
      };
    })();''')
    try:
        load(page, url)
        observations = []
        profiles = page.locator('#profile option').evaluate_all('(options) => options.map((option) => option.value)')
        assert len(profiles) == 7, profiles
        for index, profile in enumerate(profiles):
            page.select_option('#profile', profile)
            start(page)
            assert page.locator('#profile').is_disabled(), 'Профиль доступен для смены посреди сессии'
            page.locator('#profile').evaluate('''(select, other) => {
              select.value = other;
              select.dispatchEvent(new Event('change', { bubbles: true }));
            }''', profiles[(index + 1) % len(profiles)])
            audio_after(page, 0.35)
            observed = page.evaluate('''async () => {
              const { base } = await import('./.generated/examples/profile-prototype/probe.js');
              const { evaluateProfileMatrix } = await import('./.generated/packages/profiles/src/index.js');
              const { profile, seed, lastGraphics, lastAudio } = window.profileProbe.report();
              const graphics = evaluateProfileMatrix(profile, base, seed, lastGraphics.time).graphics;
              const audio = evaluateProfileMatrix(profile, base, seed, lastAudio.time).audio;
              const graphicsBindings = {
                uContrast: 'fieldContrast', uBlur: 'blurDepth', uRefraction: 'refraction',
                uLayers: 'layerSeparation', uSoftness: 'formSoftness', uWarp: 'warpAmount',
                uDensity: 'elementDensity', uMotionSpeed: 'motionSpeed', uPulseAmp: 'pulseAmplitude',
                uTemp: 'paletteTemperature', uLuminance: 'paletteLuminance',
                uAccent: 'accentSaturation', uGrain: 'grainAmount',
              };
              const audioBindings = { ...Object.fromEntries(Object.keys(audio).map((key) => [key, key])),
                baseFrequencyHz: 'frequency', masterGain: 'gain' };
              return { profile, audioProfile: lastAudio.profile, seed, audioSeed: lastAudio.seed,
                graphicsTime: lastGraphics.time, audioTime: lastAudio.time,
                missingUniforms: Object.keys(graphicsBindings).filter((uniform) => !Object.hasOwn(window.matrixUniforms, uniform)),
                graphicsError: Math.max(...Object.entries(graphicsBindings).map(([uniform, key]) =>
                  Math.abs(window.matrixUniforms[uniform] - graphics[key]))),
                audioError: Math.max(...Object.entries(audioBindings).map(([target, key]) =>
                  Math.abs(lastAudio.controls[key] - audio[target]))),
              };
            }''')
            assert observed['profile'] == observed['audioProfile'] == profile, observed
            assert observed['seed'] == observed['audioSeed'], observed
            assert observed['graphicsError'] is not None and observed['graphicsError'] < 1e-8, observed
            assert observed['audioError'] is not None and observed['audioError'] < 1e-8, observed
            validate_trajectory(report(page))
            stop(page)
            assert page.locator('#profile').is_enabled(), 'Профиль нельзя выбрать перед повторным запуском'
            observations.append(observed)
        return observations
    finally:
        page.close()


def check_matrix_telemetry_faults(context, url):
    failures = {
        'seed': 'seed-mismatch', 'profile': 'profile-mismatch', 'time': 'invalid-sample-time',
        'control': 'control-mismatch',
    }
    for fault, expected in failures.items():
        page = context.new_page()
        try:
            page.add_init_script(f'''(() => {{
              const NativeNode = window.AudioWorkletNode;
              window.AudioWorkletNode = class extends NativeNode {{
                constructor(context, name, options) {{
                  const fault = {json.dumps(fault)};
                  if (fault === 'seed') options.processorOptions.seed += 1;
                  if (fault === 'profile') options.processorOptions.profile = 'geometric';
                  super(context, name, options);
                  this.port.addEventListener('message', ({{ data }}) => {{
                    if (data.type !== 'sample') return;
                    if (fault === 'time') data.time = -1;
                    if (fault === 'control') data.controls.frequency += 7;
                  }});
                }}
              }};
            }})();''')
            load(page, url)
            start(page)
            page.wait_for_function('window.profileProbe.report()?.audioChecks > 2', polling=50)
            assert report(page)['issue'] == expected, report(page)
            stop(page)
        finally:
            page.close()
    return list(failures.values())


def offline_audio(page, timeout=8000):
    render = '''async (timeoutMs) => {
      let timeout;
      try {
        return await Promise.race([window.profileProbe.offline(), new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('OfflineAudioContext не завершил рендер')), timeoutMs);
        })]);
      } finally { clearTimeout(timeout); }
    }'''
    result = page.evaluate(render, timeout)
    if not result['available']:
        return result
    repeated = page.evaluate(render, timeout)
    assert repeated['available'] and repeated['finite'] and result['finite'], (result, repeated)
    assert max(result['maxStep'], repeated['maxStep']) < 0.01, 'Скачок пробного осциллятора'
    for window in ('before', 'during', 'after'):
        assert all(abs(a - b) < 1e-8 for a, b in zip(result[window], repeated[window])), (window, result, repeated)
    assert all(value > 0 for time in ('before', 'during', 'after') for value in result[time])
    assert result['before'] != result['after'], 'Обновление не повлияло на записанный аудиосигнал'
    result['repeatFingerprintMatches'] = result['fingerprint'] == repeated['fingerprint']
    return result


def check_deadlines(page):
    start(page)
    observed = []
    for number, (name, settings) in enumerate([('delayed-ack', {'delay': 500}), ('lost-ack', {'drop': True}), ('main-stall', None)], 1):
        if settings:
            page.evaluate('(fault) => window.profileProbe.injectAcknowledgementFault(fault)', settings)
        if name == 'main-stall':
            page.evaluate('''() => {
              document.querySelector('#update').click();
              const until = performance.now() + 500;
              while (performance.now() < until) { /* Имитация занятого главного потока. */ }
            }''')
        else:
            page.click('#update')
        page.wait_for_function('(number) => window.profileProbe.report()?.expiredUpdates === number', arg=number, polling=50)
        summary = report(page)
        assert summary['updates'] == 0 and summary['activeEnergy'] == 0.25, summary
        validate_trajectory(summary)
        observed.append({'scenario': name, 'status': 'passed', 'expiredUpdates': number,
                         'updates': summary['updates'], 'maxControlError': summary['maxControlError']})
    page.click('#update')
    page.wait_for_function('window.profileProbe.report()?.updates === 1', polling=50)
    stop(page)
    return observed


def check_program_failure(context, url):
    page = context.new_page()
    page.set_default_timeout(20000)
    page.add_init_script("""(() => {
      const Native = window.AudioContext;
      window.AudioContext = class extends Native {
        get audioWorklet() { return { addModule: () => Promise.reject(new Error('Введённый отказ программы.')) }; }
      };
    })();""")
    try:
        load(page, url)
        page.click('#start')
        wait_state(page, 'Введённый отказ программы.')
        assert resources(page) == ZERO
    finally:
        page.close()


def check_context_loss_during_start(context, url):
    results = []
    for stage in ('resume', 'addModule'):
        page = context.new_page()
        page.set_default_timeout(12000)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        try:
            load(page, url)
            available = page.evaluate('''() => Boolean(document.querySelector('canvas')
                .getContext('webgl2')?.getExtension('WEBGL_lose_context'))''')
            if not available:
                results.append({'stage': stage, 'status': 'unsupported-backend'})
                continue
            page.evaluate('''(stage) => {
              const NativeContext = window.AudioContext;
              const NativeNode = window.AudioWorkletNode;
              const gate = { release: null, loads: 0, nodes: 0, closes: 0, released: false };
              const suspend = () => new Promise((resolve) => { gate.release = resolve; });
              window.AudioContext = class extends NativeContext {
                resume() { return stage === 'resume' ? suspend() : super.resume(); }
                close() {
                  gate.closes += 1;
                  return super.close().then(() => { gate.released = true; });
                }
                get audioWorklet() {
                  return { addModule: () => { gate.loads += 1; return suspend(); } };
                }
              };
              window.AudioWorkletNode = class extends NativeNode {
                constructor(...args) { gate.nodes += 1; super(...args); }
              };
              window.lossGate = gate;
            }''', stage)
            page.click('#start')
            page.wait_for_function('window.lossGate.release !== null', polling=50)
            assert resources(page) == {**ZERO, 'contexts': 1, 'fields': 1}
            page.evaluate("document.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()")
            message = 'Контекст WebGL потерян. Перезагрузите страницу для нового запуска.'
            wait_state(page, message)
            assert resources(page) == ZERO, 'После потери WebGL до завершения подготовки остались ресурсы'
            late = page.evaluate('''async () => {
              window.lossGate.release();
              await new Promise((resolve) => setTimeout(resolve, 0));
              return { loads: window.lossGate.loads, nodes: window.lossGate.nodes,
                closes: window.lossGate.closes, released: window.lossGate.released };
            }''')
            assert late == {'loads': int(stage == 'addModule'), 'nodes': 0, 'closes': 1, 'released': True}, late
            assert resources(page) == ZERO and report(page) is None and not errors
            assert page.locator('#start').is_disabled() and page.locator('#update').is_disabled() and page.locator('#stop').is_disabled()
            assert page.locator('#status').evaluate('(output) => output.value') == message
            results.append({'stage': stage, 'status': 'passed'})
        finally:
            page.close()
    return results


def check_offline_timeout(context, url):
    page = context.new_page()
    try:
        load(page, url)
        page.evaluate('() => { window.profileProbe.offline = () => new Promise(() => {}); }')
        try:
            offline_audio(page, 50)
        except BrowserError as error:
            assert 'OfflineAudioContext не завершил рендер' in str(error)
        else:
            raise AssertionError('Зависание OfflineAudioContext прошло как успешная проверка')
    finally:
        page.close()


def browser_case(browser, engine, viewport, rate=1):
    width, height, dpr = VIEWPORTS[viewport]
    options = {'viewport': {'width': width, 'height': height}, 'device_scale_factor': dpr}
    if dpr > 1:
        options['has_touch'] = True
        if engine != 'firefox':
            options['is_mobile'] = True
    context = browser.new_context(**options)
    page = context.new_page()
    page.set_default_timeout(12000)
    session = context.new_cdp_session(page) if engine == 'chromium' else None
    if session:
        session.send('Emulation.setCPUThrottlingRate', {'rate': rate})
    return context, page, session


def load(page, url):
    page.goto(url, wait_until='load')
    page.wait_for_function('typeof window.profileProbe === "object"', polling=50)
    return page.evaluate('''() => ({
      webgl2: Boolean(document.createElement('canvas').getContext('webgl2')),
      audioWorklet: Boolean(window.AudioContext && window.AudioWorkletNode),
      offlineAudio: Boolean(window.OfflineAudioContext),
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
      userAgent: navigator.userAgent,
    })''')


def heap(session):
    if not session:
        return None
    try:
        return session.send('Runtime.getHeapUsage')
    except BrowserError:
        return None


def no_backend(context, url):
    page = context.new_page()
    page.set_default_timeout(12000)
    page.add_init_script('''(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
        return kind === 'webgl2' ? null : original.call(this, kind, ...args);
      };
    })();''')
    try:
        load(page, url)
        page.click('#start')
        if page.evaluate('Boolean(window.AudioContext && window.AudioWorkletNode)'):
            wait_state(page, 'В этом браузере недоступен WebGL 2.')
        else:
            wait_state(page, 'В этом браузере недоступен AudioWorklet.')
        assert resources(page) == ZERO, 'После отказа backend остались ресурсы'
    finally:
        page.close()

    page = context.new_page()
    page.set_default_timeout(12000)
    page.add_init_script("Object.defineProperty(window, 'AudioWorkletNode', { value: undefined });")
    try:
        load(page, url)
        page.click('#start')
        wait_state(page, 'В этом браузере недоступен AudioWorklet.')
        assert resources(page) == ZERO, 'После отказа AudioWorklet остались ресурсы'
    finally:
        page.close()


def smoke(browser, engine, url, only_desktop):
    live = 0
    for viewport in ('desktop',) if only_desktop else VIEWPORTS:
        context, page, session = browser_case(browser, engine, viewport)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        stage = 'загрузка прототипа'
        try:
            capabilities = load(page, url)
            before = heap(session)
            offline = None
            if viewport == 'desktop':
                stage = 'офлайн-аудио и негативная проверка его тайм-аута'
                offline_page = context.new_page()
                try:
                    load(offline_page, url)
                    offline = offline_audio(offline_page)
                finally:
                    offline_page.close()
                check_offline_timeout(context, url)
            stage = 'отсутствие одного backend'
            no_backend(context, url)
            if not (capabilities['webgl2'] and capabilities['audioWorklet']):
                emit(mode='smoke', engine=engine, viewport=viewport, status='unsupported-backend',
                     capabilities=capabilities, backendUnavailableHandled=True, offline=offline)
                continue
            stage = 'просроченные и потерянные ACK'
            deadlines = check_deadlines(page) if viewport == 'desktop' else None
            loss_during_start = None
            if viewport == 'desktop':
                stage = 'отказ загрузки программы'
                check_program_failure(context, url)
                stage = 'отказ AudioWorklet'
                start(page)
                page.evaluate('window.profileProbe.injectWorkletFault()')
                wait_state(page, 'Ошибка профиля.')
                assert resources(page) == ZERO
            stage = 'запуск и обновление'
            first = exercise_session(page)
            stage = 'повторный запуск и обновление'
            repeated = exercise_session(page)
            matrix = telemetry_faults = None
            if viewport == 'desktop':
                stage = 'профили и фактические цели графики и DSP'
                matrix = check_matrix_session(context, url)
                stage = 'несовпадение профиля, seed, времени и целей DSP'
                telemetry_faults = check_matrix_telemetry_faults(context, url)
            stage = 'отказ WebGL и чистый запуск после перезагрузки'
            start(page)
            lost = page.evaluate('window.profileProbe.loseContext()')
            if lost:
                wait_state(page, 'Контекст WebGL потерян. Перезагрузите страницу для нового запуска.')
                assert resources(page) == ZERO and page.locator('#start').is_disabled()
                load(page, url)
                start(page)
                stop(page)
            else:
                stop(page)
            assert not errors, errors
            finished_resources = resources(page)
            after = heap(session)
            # В WebKit принудительная потеря контекста может затронуть другую страницу того же процесса.
            page.close()
            if viewport == 'desktop':
                stage = 'потеря WebGL во время асинхронного запуска'
                loss_during_start = check_context_loss_during_start(context, url)
            emit(mode='smoke', engine=engine, viewport=viewport, status='passed', capabilities=capabilities,
                 offline=offline, contextLoss='passed-reload' if lost else 'unavailable', deadlines=deadlines,
                 contextLossDuringStart=loss_during_start,
                 programAndWorkletFaults='passed' if viewport == 'desktop' else None,
                 heapBefore=before, heapAfter=after, resources=finished_resources,
                 first=first, repeated=repeated, matrix=matrix, telemetryFaults=telemetry_faults,
                 backendUnavailableHandled=True)
            live += 1
        except (BrowserError, AssertionError) as error:
            diagnostics = {'pageErrors': errors}
            if not page.is_closed():
                try:
                    diagnostics.update(status=page.locator('#status').evaluate('(output) => output.value'), summary=report(page))
                except BrowserError:
                    pass
            raise AssertionError(f'{viewport}, {stage}: {error}. Состояние: {json.dumps(diagnostics, ensure_ascii=False)}') from error
        finally:
            context.close()
    return live


def performance_cases(engine, software):
    if software:
        return [('desktop', 1, quality, 0) for quality in ('full', 'low')]
    if engine != 'chromium':
        return [('desktop', 1, 'full', 0), ('phone-dpr2', 1, 'low', 0)]
    return (
        [('desktop', 1, quality, method) for quality in ('full', 'low') for method in range(4)]
        + [('desktop', rate, 'full', 0) for rate in (2, 4, 6)]
        + [(phone, 1, 'low', 0) for phone in ('phone-dpr2', 'phone-dpr3')]
    )


def performance(browser, engine, url, args):
    live = 0
    for viewport, rate, quality, method in performance_cases(engine, args.software):
        context, page, session = browser_case(browser, engine, viewport, rate)
        try:
            capabilities = load(page, url)
            if not (capabilities['webgl2'] and capabilities['audioWorklet']):
                emit(mode='perf', engine=engine, viewport=viewport, cpuRate=rate, status='unsupported-backend', capabilities=capabilities)
                continue
            before = heap(session)
            for run in range(args.repeats):
                start(page, method, quality)
                page.wait_for_timeout(args.warmup * 1000)
                page.evaluate('window.profileProbe.resetMetrics()')
                page.wait_for_timeout(args.seconds * 1000)
                result = report(page)
                validate_trajectory(result)
                stop(page)
                emit(mode='perf', engine=engine, viewport=viewport, cpuRate=rate, software=args.software,
                     resolution='384×216' if quality == 'low' else '640×360', method=method, repeat=run + 1,
                     status='passed', capabilities=capabilities, result=result,
                     heapBefore=before, heapAfter=heap(session), resources=resources(page))
            live += 1
        finally:
            context.close()
    return live


def soak(browser, engine, url, seconds):
    context, page, session = browser_case(browser, engine, 'desktop')
    try:
        capabilities = load(page, url)
        if not (capabilities['webgl2'] and capabilities['audioWorklet']):
            emit(mode='soak', engine=engine, status='unsupported-backend', capabilities=capabilities)
            return 0
        before = heap(session)
        start(page)
        started = monotonic()
        updates = 0
        while monotonic() - started < seconds:
            page.click('#update')
            updates += 1
            page.wait_for_function('(updates) => window.profileProbe.report()?.updates >= updates', arg=updates)
            remaining = seconds - (monotonic() - started)
            if remaining > 0:
                page.wait_for_timeout(min(10, remaining) * 1000)
        elapsed = monotonic() - started
        result = report(page)
        validate_trajectory(result)
        stop(page)
        emit(mode='soak', engine=engine, status='passed', elapsed=elapsed, capabilities=capabilities,
             result=result, heapBefore=before, heapAfter=heap(session), resources=resources(page))
        return 1
    finally:
        context.close()


def validate_outcomes(outcomes, required, require_live):
    missing = [engine for engine in required if outcomes.get(engine) in (None, 'browser-unavailable')]
    failing = [engine for engine, status in outcomes.items() if status == 'failed']
    if missing or failing or (require_live and 'passed' not in outcomes.values()):
        raise SystemExit(f'Браузерная матрица не завершена. Недоступные обязательные: {missing}. Ошибки: {failing}. Статусы: {outcomes}.')


def run_matrix(playwright, url, args):
    outcomes = {}
    for engine in args.engine:
        flags = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] if args.software else []
        try:
            channel = 'chromium' if engine == 'chromium' and not args.executable else None
            browser = getattr(playwright, engine).launch(args=flags, channel=channel, executable_path=args.executable, timeout=15000)
        except BrowserError as error:
            outcomes[engine] = 'browser-unavailable'
            emit(mode=args.mode, engine=engine, status='browser-unavailable', platform=platform.platform(),
                 reason=str(error).splitlines()[0], flags=flags, arguments=sys.argv[1:])
            continue
        try:
            emit(mode='environment', engine=engine, version=browser.version, platform=platform.platform(),
                 python=platform.python_version(), playwright=version('playwright'), flags=flags,
                 arguments=sys.argv[1:])
            if args.mode == 'smoke':
                live = smoke(browser, engine, url, args.desktop_only)
            elif args.mode == 'perf':
                live = performance(browser, engine, url, args)
            else:
                live = soak(browser, engine, url, args.soak_seconds)
            outcomes[engine] = 'passed' if live else 'unsupported-backend'
        except (BrowserError, AssertionError) as error:
            outcomes[engine] = 'failed'
            emit(mode=args.mode, engine=engine, status='failed', reason=str(error))
        finally:
            browser.close()
    emit(mode='summary', outcomes=outcomes)
    validate_outcomes(outcomes, args.require_engine, args.require_live)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mode', choices=['smoke', 'perf', 'soak'], default='smoke')
    parser.add_argument('--engine', action='append', choices=['chromium', 'firefox', 'webkit'])
    parser.add_argument('--seconds', default=2, type=float, help='Длительность измеряемого окна')
    parser.add_argument('--warmup', default=0.5, type=float, help='Прогрев перед измерением')
    parser.add_argument('--repeats', default=2, type=int, help='Число измерений каждого сценария')
    parser.add_argument('--soak-seconds', default=60, type=float, help='Длительность реального прогона')
    parser.add_argument('--software', action='store_true', help='Использовать SwiftShader в Chromium')
    parser.add_argument('--desktop-only', action='store_true', help='Один размер для обязательной проверки CI')
    parser.add_argument('--require-engine', action='append', default=[], choices=['chromium', 'firefox', 'webkit'])
    parser.add_argument('--require-live', action='store_true', help='Вернуть ошибку, если ни один браузер не вывел графику и звук')
    parser.add_argument('--executable', help='Путь к установленному Chromium или Chrome')
    args = parser.parse_args()
    args.engine = args.engine or (['chromium'] if args.software or args.executable else ['chromium', 'firefox', 'webkit'])
    if (args.software or args.executable) and args.engine != ['chromium']:
        parser.error('Для SwiftShader или пути к Chrome выбери Chromium.')
    if (not all(isfinite(value) for value in (args.seconds, args.warmup, args.soak_seconds))
            or args.seconds <= 0 or args.warmup < 0 or args.repeats < 1 or args.soak_seconds <= 0):
        parser.error('Длительности и число повторов должны задавать непустое измерение.')
    root = Path(__file__).resolve().parent
    handler = partial(QuietHandler, directory=root)
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as playwright:
                run_matrix(playwright, f'http://127.0.0.1:{server.server_port}/', args)
        finally:
            server.shutdown()
            thread.join()


if __name__ == '__main__':
    main()
