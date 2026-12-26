// Mirror services/videoSource.ts. Never accept arbitrary UTM or referrer text.
const platforms = new Set([
  'youtube',
  'substack',
  'rutube',
  'dsgners',
  'vimeo',
  'dailymotion',
  'tumblr',
  'x',
  'reddit',
  'threads',
  'pinterest',
  'linkedin',
  'instagram',
  'vk',
  'telegram',
  'tenchat',
  'bluesky',
  'tiktok',
  'medium',
  'blogger',
  'beehiiv',
  'dribbble',
  'flipboard',
  'mastodon',
]);
export function videoPlatform(source: string) {
  const [type, site, item, ...extra] = source.split('/');
  if (
    type === 'video' &&
    platforms.has(site) &&
    !extra.length &&
    (['bakery26-ru', 'bakery26-en', 'bakery26', 'ref'].includes(item) ||
      (site === 'youtube' && item === 'profile'))
  )
    return site;
}
