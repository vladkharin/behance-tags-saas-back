import { classifyTraffic } from './traffic';

describe('Public request classification', () => {
  it.each([
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 (Linux; Android) AppleWebKit/537.36 (compatible; Google-InspectionTool/1.0;)',
    'GoogleOther/1.0',
    'AdsBot-Google-Mobile',
    'Mozilla/5.0 (compatible; Baiduspider/2.0)',
    'Mozilla/5.0 AppleWebKit/605.1.15 Applebot/0.1',
    'YandexBot/3.0',
    'YandexImages/3.0',
    'bingbot/2.0',
    'GPTBot/1.0',
    'ChatGPT-User/1.0',
    'OAI-SearchBot/1.0',
    'Mozilla/5.0 (compatible; ClaudeBot/1.0)',
    'Mozilla/5.0 (compatible; AhrefsBot/7.0)',
    'facebookexternalhit/1.1',
    'meta-externalagent/1.1',
    'TelegramBot (like TwitterBot)',
    'Slackbot-LinkExpanding 1.0',
    'Discordbot/2.0',
    'Twitterbot/1.0',
    'vkShare; +http://vk.com/dev/Share',
  ])('recognizes crawler or preview %s before browser tokens', (ua) => {
    expect(classifyTraffic(ua)).toBe('bot');
  });
  it.each([
    'BeRanked-Internal-QA-Asset/1.0',
    'beranked-smoke-test/1.0',
    'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/128.0.0.0 Safari/537.36',
    'Mozilla/5.0 AppleWebKit/605.1.15 Chrome-Lighthouse',
    'curl/8.1.1',
    'node',
    'k6/1.0',
    'python-requests/2.0',
    'Playwright/1.0',
    'Mozilla/5.0 (compatible; UptimeRobot/2.0)',
  ])('recognizes automated probes %s', (ua) => {
    expect(classifyTraffic(ua)).toBe('probe');
  });
  it.each([
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:134.0) Gecko/20100101 Firefox/134.0',
    'Mozilla/5.0 (Linux; Android 15; Google Pixel 9; wv) AppleWebKit/537.36 Chrome/133.0.0.0 Mobile Safari/537.36 Telegram-Android/11.0',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 370.0.0',
    'Mozilla/5.0 (Linux; Android 9; Lenovo K6) Chrome/111 Mobile Safari/537.36',
    'Mozilla/5.0 (Linux; Android 14; CUBOT X30) Chrome/133.0 YaBrowser/25.1.1 Mobile Safari/537.36',
  ])('keeps ordinary browser and webview %s', (ua) => {
    expect(classifyTraffic(ua)).toBe('browser');
  });
  it.each([undefined, '', '  ', 'custom-client'])(
    'does not qualify an opaque agent %p',
    (ua) => {
      expect(classifyTraffic(ua)).toBe('unknown');
    },
  );
});
