import unittest
from unittest.mock import Mock

from playwright.sync_api import Error as BrowserError

from benchmark import offline_audio, validate_outcomes


class ПроверкаРаннера(unittest.TestCase):
    def test_падение_обязательного_браузера_не_пропускается(self):
        with self.assertRaises(SystemExit):
            validate_outcomes({'chromium': 'passed', 'firefox': 'browser-unavailable'}, ['firefox'], False)

    def test_отсутствие_бекенда_не_означает_успешный_живой_вывод(self):
        with self.assertRaises(SystemExit):
            validate_outcomes({'firefox': 'unsupported-backend'}, ['firefox'], True)
        validate_outcomes({'firefox': 'unsupported-backend'}, ['firefox'], False)

    def test_ошибка_проверки_не_маскируется_другим_браузером(self):
        with self.assertRaises(SystemExit):
            validate_outcomes({'chromium': 'passed', 'webkit': 'failed'}, [], True)

    def test_таймаут_офлайн_рендера_остаётся_ошибкой(self):
        page = Mock()
        page.evaluate.side_effect = BrowserError('OfflineAudioContext не завершил рендер')
        with self.assertRaisesRegex(BrowserError, 'не завершил'):
            offline_audio(page)
