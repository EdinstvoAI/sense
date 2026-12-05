"""Измеряет четыре метода в Chromium на двух размерах кадра."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, _format, *args):
        pass


def measure(page, method, quality, seconds):
    page.select_option('#method', str(method))
    page.select_option('#quality', quality)
    page.click('#start')
    page.wait_for_function("window.profileProbe.report()?.frames >= 12")
    initial = page.evaluate('window.profileProbe.report()')
    assert initial['audibleSamples'] > 0, 'Анализатор не обнаружил сигнал до обновления'
    page.click('#update')
    page.wait_for_function('window.profileProbe.report()?.updates === 1')
    applied = page.evaluate('window.profileProbe.report()')
    page.wait_for_function('(end) => window.profileProbe.report()?.productionTime >= end', arg=seconds)
    result = page.evaluate('window.profileProbe.report()')
    assert result['frames'] > applied['frames'], 'После обновления не было новых кадров'
    assert result['audibleSamples'] > applied['audibleSamples'], 'Анализатор не обнаружил сигнал после обновления'
    assert result['audio'] == 'running', 'Аудиоконтекст не продолжил воспроизведение'
    assert result['activeEnergy'] > initial['activeEnergy'], 'Новые параметры не вступили в силу'
    assert result['activeFrequency'] > initial['activeFrequency'], 'Частота генератора не изменилась'
    assert result['audioFrequency'] > initial['audioFrequency'], 'Аудиопараметр частоты не изменился'
    page.click('#stop')
    page.wait_for_function("document.querySelector('#status').value === 'Остановлено.'")
    return {'method': method, 'resolution': '640×360' if quality == 'full' else '384×216', **result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--seconds', default=4, type=float, help='Секунды генерации в каждом прогоне')
    parser.add_argument('--software', action='store_true', help='Использовать SwiftShader')
    parser.add_argument('--executable', help='Путь к установленному Chromium или Chrome')
    arguments = parser.parse_args()
    if arguments.seconds < 2:
        parser.error('Для проверки до и после обновления нужно не меньше двух секунд.')
    root = Path(__file__).resolve().parent
    handler = partial(QuietHandler, directory=root)
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as playwright:
                flags = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] if arguments.software else []
                browser = playwright.chromium.launch(args=flags, executable_path=arguments.executable)
                page = browser.new_page()
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(f'http://127.0.0.1:{server.server_port}/')
                print(f'Chromium {browser.version}', flush=True)
                for quality in ('full', 'low'):
                    for method in range(4):
                        print(json.dumps(measure(page, method, quality, arguments.seconds), ensure_ascii=False), flush=True)
                assert not errors, errors
                browser.close()
        finally:
            server.shutdown()
            thread.join()


if __name__ == '__main__':
    main()
