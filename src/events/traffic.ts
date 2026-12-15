export type TrafficClass = 'browser' | 'bot' | 'probe' | 'unknown';

// This is a measurement heuristic only. Never use it to authorize requests
// or block access. Only the resulting class can cross the persistence boundary.
const crawlers = [
  /\b(?:Googlebot|Google-InspectionTool|GoogleOther|Google-Extended|Google-Read-Aloud|Google-Site-Verification|Mediapartners-Google|AdsBot-Google|Storebot-Google|APIs-Google)\b/i,
  /\b(?:Yandex(?:Bot|Images|Video|Media|News|Blogs|ScreenshotBot|RenderResourcesBot|AccessibilityBot|MobileBot|Direct|Favicons|Webmaster|Pagechecker|Tracker|SearchShop|Userproxy|Additional|Calendar)|Baiduspider|Applebot|bingbot|BingPreview|adidxbot|DuckDuckBot|DuckDuckGo-Favicons-Bot|PetalBot|Slurp)\b/i,
  /\b(?:GPTBot|ChatGPT-User|OAI-SearchBot|ClaudeBot|Claude-User|Claude-SearchBot|anthropic-ai|PerplexityBot|Perplexity-User|CCBot)\b/i,
  /\b(?:TelegramBot|Twitterbot|Slackbot|Discordbot|LinkedInBot|facebookexternalhit|Facebot|meta-externalagent|meta-externalfetcher|vkShare|Pinterestbot|SkypeUriPreview|WhatsApp|Mail\.RU_Bot)\b/i,
  /\b(?:bot|spider|crawler|[a-z0-9_-]{1,48}(?:bot|spider|crawler)(?=\/))\b/i,
];
const probes = [
  /\bBeRanked(?:[-_/]|\s+(?:qa|check|probe|smoke|audit)\b)/i,
  /\b(?:HeadlessChrome|PhantomJS|Lighthouse|Chrome-Lighthouse|PageSpeed|Puppeteer|Playwright|Selenium|WebPageTest|UptimeRobot|Pingdom|GTmetrix|SpeedCurve)\b/i,
  /^(?:k6|node|python|httpie)(?:[\s/]|$)/i,
  /\b(?:curl|wget|python-requests|python-urllib|python-httpx|aiohttp|Go-http-client|PostmanRuntime|axios|undici|node-fetch|libwww-perl|okhttp)\b/i,
];

export function classifyTraffic(userAgent?: string): TrafficClass {
  if (!userAgent?.trim()) return 'unknown';
  if (probes.some((re) => re.test(userAgent))) return 'probe';
  if (crawlers.some((re) => re.test(userAgent))) return 'bot';
  // Telegram and Instagram webviews include normal browser tokens.
  if (
    /\b(?:Mozilla|AppleWebKit|Firefox|Chrome|Safari|Opera|Edg)\//i.test(
      userAgent,
    )
  )
    return 'browser';
  return 'unknown';
}
