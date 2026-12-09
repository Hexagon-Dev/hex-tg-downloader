import followRedirects from 'follow-redirects';
import { retry } from './utils.js';

const TIKTOK_WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TIKTOK_APP_UA =
  'com.zhiliaoapp.musically/2023009040 (Linux; U; Android 13; en_US; ASUS_Z01QD)';

export function validateTikTokURL(url) {
  if (!url || !/https:\/\/(vm|vt|www)\.tiktok\.com/.test(url)) {
    throw new Error('Please provide a valid TikTok URL.');
  }

  if (/https:\/\/vt\.tiktok\.com/.test(url)) {
    url = url.replace('https://vt.', 'https://vm.');
  }

  return url;
}

export async function parseTikTokUrl(url) {
  let meta;

  try {
    meta = await retry(() => getMeta(url, true));
  } catch (error) {
    throw new Error(`Failed to fetch tiktok url, error: ${error.message}`);
  }

  if (meta.images.length) {
    return meta.images;
  } else if (meta.url) {
    return meta.url;
  } else {
    throw new Error('Failed to fetch tiktok url, URL is not available.');
  }
}

function decodeTikTokEscapes(value) {
  return value.replace(/\\u([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function isTikTokContentUrl(url) {
  return /\/(video|photo)\//.test(url);
}

function followRedirectUrl(url) {
  const lib = url.startsWith('https:') ? followRedirects.https : followRedirects.http;

  return new Promise((resolve, reject) => {
    const request = lib.get(
      url,
      {
        headers: {
          'User-Agent': TIKTOK_WEB_UA,
        },
      },
      (response) => {
        resolve(response.responseUrl || url);
        response.resume();
      },
    );

    request.on('error', reject);
  });
}

async function resolveTikTokPageUrl(url) {
  if (isTikTokContentUrl(url)) {
    return url;
  }

  if (url.includes('/t/')) {
    url = await followRedirectUrl(url);

    if (isTikTokContentUrl(url)) {
      return url;
    }
  }

  const response = await fetch(url, {
    redirect: 'follow',
    headers: {
      'User-Agent': TIKTOK_WEB_UA,
    },
  });

  if (isTikTokContentUrl(response.url)) {
    return response.url;
  }

  const text = await response.text();
  const canonicalMatch = text.match(/"canonical":\s*"([^"]+)"/);

  if (canonicalMatch?.[1]) {
    return decodeTikTokEscapes(canonicalMatch[1]);
  }

  const linkCanonical = text.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i);

  if (linkCanonical?.[1]) {
    return linkCanonical[1];
  }

  const itemIdMatch = text.match(/"id":"(\d{15,25})"/);

  if (itemIdMatch?.[1]) {
    return `https://www.tiktok.com/video/${itemIdMatch[1]}`;
  }

  const redirectedUrl = await followRedirectUrl(url);

  if (isTikTokContentUrl(redirectedUrl)) {
    return redirectedUrl;
  }

  throw new Error('Failed to fetch tiktok video, URL is not available.');
}

function extractVideoIdFromUrl(url) {
  const videoMatch = url.match(/\/video\/(\d+)/);

  if (videoMatch) {
    return videoMatch[1];
  }

  const photoMatch = url.match(/\/photo\/(\d+)/);

  if (photoMatch) {
    return photoMatch[1];
  }

  throw new Error('Invalid TikTok URL');
}

const getId = async (url) => {
  const pageUrl = await resolveTikTokPageUrl(url);
  return extractVideoIdFromUrl(pageUrl);
};

const getMeta = async (url, watermark) => {
  const id = await getId(url);
  const apiUrl = `https://api22-normal-c-alisg.tiktokv.com/aweme/v1/feed/?aweme_id=${id}&iid=7318518857994389254&device_id=7318517321748022790&channel=googleplay&app_name=musical_ly&version_code=300904&device_platform=android&device_type=ASUS_Z01QD&version=9`;
  const request = await fetch(apiUrl, {
    method: 'OPTIONS',
    headers: {
      'User-Agent': TIKTOK_APP_UA,
    },
  });
  const body = await request.text();

  if (body.includes('ratelimit triggered')) {
    throw new Error('Rate limit triggered. Please try again later.');
  }

  let res;
  try {
    res = JSON.parse(body);
  } catch (err) {
    throw new Error(`Failed to parse JSON response: ${err.message}`);
  }

  const aweme = res?.aweme_list?.[0];

  if (!aweme || aweme.aweme_id?.toString() !== id?.toString()) {
    throw new Error('Video not found or deleted.');
  }

  let urlMedia = null;
  let imageUrls = [];

  // Check if video is a slideshow.
  if (aweme.image_post_info) {
    // Get all image urls.
    aweme.image_post_info.images.forEach((element) => {
      // url_list[0] contains a webp.
      // url_list[1] contains a jpeg.
      imageUrls.push(element.display_image.url_list[1]);
    });
  } else if (aweme.video) {
    const video = aweme.video;

    if (watermark && video.download_addr && video.download_addr.url_list && video.download_addr.url_list.length > 0) {
      // Try to take the smallest video.
      if (video.bit_rate) {
        urlMedia = video.bit_rate
          .reduce((lowest, item) => (lowest.bit_rate && item.bit_rate < lowest.bit_rate) ? item : lowest)
          .play_addr.url_list[0];
      }

      if (!urlMedia) {
        urlMedia = video.download_addr.url_list[0];
      }
    }

    if (urlMedia === null) {
      if (video.play_addr && video.play_addr.url_list && video.play_addr.url_list.length > 0) {
        urlMedia = video.play_addr.url_list[0];
      } else {
        throw new Error('Error: video download_addr or play_addr or their url_list is missing.');
      }
    }
  } else {
    throw new Error('Error: video or image_post_info is missing in the aweme object.');
  }

  return {
    url: urlMedia,
    images: imageUrls,
    id: id,
  };
};