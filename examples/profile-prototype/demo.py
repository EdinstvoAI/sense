"""Записывает живой вывод WebGL и AudioWorklet, четыре метода и скриншоты."""

import argparse
from base64 import b64decode
from functools import partial
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import platform
from threading import Thread

from playwright.sync_api import sync_playwright

from benchmark import QuietHandler, load, start, stop


RECORD = r'''async () => {
  const live = window.profileProbe.recordStream();
  const input = document.createElement('video');
  input.srcObject = new MediaStream(live.getVideoTracks());
  input.muted = true;
  await input.play();
  const frame = document.createElement('canvas');
  frame.width = 768;
  frame.height = 488;
  const context = frame.getContext('2d');
  const output = frame.captureStream(30);
  for (const track of live.getAudioTracks()) output.addTrack(track);
  const recorder = new MediaRecorder(output, { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 2500000 });
  const chunks = [];
  recorder.ondataavailable = ({data}) => { if (data.size) chunks.push(data); };
  const draw = () => {
    context.fillStyle = '#171828';
    context.fillRect(0, 0, 768, 488);
    context.drawImage(input, 0, 42, 768, 432);
    const method = document.querySelector('#method');
    const profile = document.querySelector('#profile');
    context.fillStyle = '#ece4f7';
    context.font = '18px system-ui';
    const profileLabel = profile ? `${profile.value}  ·  ` : '';
    context.fillText(`${profileLabel}${method.selectedOptions[0].textContent}  ·  ${document.querySelector('#status').value}`, 18, 28);
  };
  draw();
  const timer = setInterval(draw, 1000 / 30);
  recorder.start();
  window.finishDemo = () => new Promise((resolve, reject) => {
    recorder.onerror = reject;
    recorder.onstop = () => {
      clearInterval(timer);
      for (const track of [...live.getTracks(), ...output.getTracks()]) track.stop();
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
    };
    recorder.stop();
  });
}'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--profile', default='fluid')
    parser.add_argument('--filename', default='sense-profile.webm')
    parser.add_argument('--executable')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    handler = partial(QuietHandler, directory=Path(__file__).resolve().parent)
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(channel=None if args.executable else 'chromium', executable_path=args.executable)
                page = browser.new_page(viewport={'width': 860, 'height': 720}, device_scale_factor=1)
                load(page, f'http://127.0.0.1:{server.server_port}/')
                if page.locator('#profile').count():
                    page.select_option('#profile', args.profile)
                start(page)
                page.evaluate(RECORD)
                for method, name in enumerate(('noise', 'distance', 'branching', 'light')):
                    page.select_option('#method', str(method))
                    page.wait_for_timeout(1500)
                    if args.profile == 'fluid':
                        page.screenshot(path=str(args.output / f'{name}.png'))
                    page.wait_for_timeout(2000)
                    page.click('#update')
                    page.wait_for_timeout(4700)
                (args.output / args.filename).write_bytes(b64decode(page.evaluate('window.finishDemo()')))
                metadata = {'revision': args.revision, 'profile': args.profile, 'browser': f'Chromium {browser.version}',
                            'platform': platform.platform(),
                            'renderer': page.evaluate('window.profileProbe.report().renderer'), 'viewport': '860×720, DPR 1'}
                assert page.evaluate('window.profileProbe.report().updates') == 4
                if args.profile == 'fluid':
                    (args.output / 'recording.json').write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + '\n')
                stop(page)
                browser.close()
        finally:
            server.shutdown()
            thread.join()


if __name__ == '__main__':
    main()
