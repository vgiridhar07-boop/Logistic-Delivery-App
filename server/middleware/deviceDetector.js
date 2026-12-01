export class DeviceDetector {
  /**
   * Parse HTTP headers and client telemetry to classify the device
   */
  static detect(req) {
    const ua = req.headers['user-agent'] || '';
    const chMobile = req.headers['sec-ch-ua-mobile'];
    const chPlatform = req.headers['sec-ch-ua-platform'] ? req.headers['sec-ch-ua-platform'].replace(/"/g, '') : null;
    const chUa = req.headers['sec-ch-ua'] || '';

    // Screen metadata passed from frontend if available
    const screenWidth = parseInt(req.body?.screenWidth || req.headers['x-screen-width'] || '0', 10);
    const hasTouch = req.body?.hasTouch === true || req.headers['x-has-touch'] === 'true';

    // 1. Detect Operating System
    let osName = 'Unknown OS';
    if (chPlatform) {
      osName = chPlatform;
    } else if (/iPad|iPhone|iPod/i.test(ua)) {
      osName = 'iOS';
    } else if (/Android/i.test(ua)) {
      osName = 'Android';
    } else if (/Windows/i.test(ua)) {
      osName = 'Windows';
    } else if (/Macintosh|Mac OS X/i.test(ua)) {
      osName = 'macOS';
    } else if (/Linux/i.test(ua)) {
      osName = 'Linux';
    }

    // 2. Detect Client / Browser
    let clientName = 'Unknown Browser';
    if (/Edg/i.test(ua) || /Edge/i.test(chUa)) {
      clientName = 'Microsoft Edge';
    } else if (/Chrome/i.test(ua) || /Google Chrome/i.test(chUa)) {
      clientName = 'Google Chrome';
    } else if (/Safari/i.test(ua) && !/Chrome/i.test(ua)) {
      clientName = 'Apple Safari';
    } else if (/Firefox/i.test(ua)) {
      clientName = 'Mozilla Firefox';
    } else if (/MobileApp|GoodsTransport/i.test(ua)) {
      clientName = 'GoodsTransport Mobile App';
    }

    // 3. Classify Device Type (mobile, tablet, or desktop)
    let deviceType = 'desktop';

    // Priority A: Client Hints
    if (chMobile === '?1') {
      deviceType = 'mobile';
    }

    // Priority B: Tablet UA indicators
    if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) {
      deviceType = 'tablet';
    } else if (/iPhone|iPod|Android.*Mobile|BlackBerry|IEMobile|Opera Mini/i.test(ua)) {
      deviceType = 'mobile';
    }

    // Priority C: Screen metadata check
    if (screenWidth > 0) {
      if (screenWidth < 768) {
        deviceType = 'mobile';
      } else if (screenWidth <= 1024 && hasTouch) {
        deviceType = 'tablet';
      } else if (screenWidth > 1024 && !/iPhone|Android.*Mobile/i.test(ua)) {
        deviceType = 'desktop';
      }
    }

    // 4. Extract IP address
    const forwarded = req.headers['x-forwarded-for'];
    const ipAddress = forwarded
      ? forwarded.split(',')[0].trim()
      : (req.socket?.remoteAddress || req.ip || '127.0.0.1');

    // Clean IPv6-mapped IPv4 (::ffff:127.0.0.1)
    const cleanIp = ipAddress.replace(/^::ffff:/, '');

    // 5. Inferred location summary
    const locationCity = req.body?.locationHint || (cleanIp === '127.0.0.1' || cleanIp === '::1' ? 'Local Development' : 'India Region');

    return {
      deviceType,
      osName,
      clientName,
      ipAddress: cleanIp,
      locationSummary: locationCity,
    };
  }
}

export function deviceDetectionMiddleware(req, res, next) {
  req.deviceInfo = DeviceDetector.detect(req);
  next();
}
