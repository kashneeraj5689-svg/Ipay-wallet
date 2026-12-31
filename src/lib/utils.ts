export function formatINR(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: safe % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

export function formatDateTime(timestamp: number): string {
  if (!timestamp) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(timestamp));
}

export function isToday(timestamp: number): boolean {
  if (!timestamp) return false;
  const date = new Date(timestamp);
  const now = new Date();
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

export async function hashPassword(rawPassword: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(`ipay_salt_v1:${rawPassword}`);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hex = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `sha256:${hex}`;
}

export async function verifyPassword(rawPassword: string, storedPassword: string): Promise<boolean> {
  if (storedPassword.startsWith('sha256:')) {
    const hashed = await hashPassword(rawPassword);
    return hashed === storedPassword;
  }
  return rawPassword === storedPassword;
}

export function generateReferralCode(_name?: string): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  const length = 7;
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < length; i++) {
      code += chars[bytes[i] % chars.length];
    }
    return code;
  }
  for (let i = 0; i < length; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function estimateBase64Bytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  const base64Part = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return Math.ceil((base64Part.length * 3) / 4);
}

export function compressImageToBase64(
  file: File,
  maxDimension = 800,
  quality = 0.6,
  maxBytes = 150 * 1024
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Please upload a valid image file (PNG, JPG, or WEBP).'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read the selected image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Unable to decode the selected image.'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDimension || height > maxDimension) {
          if (width >= height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }

        const canvas = document.createElement('canvas');
        const renderAtSize = (w: number, h: number, q: number): string => {
          canvas.width = Math.max(1, w);
          canvas.height = Math.max(1, h);
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            throw new Error('Canvas context unavailable for image compression.');
          }
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          return canvas.toDataURL('image/jpeg', q);
        };

        try {
          let currentQuality = quality;
          let currentW = width;
          let currentH = height;
          let dataUrl = renderAtSize(currentW, currentH, currentQuality);

          while (estimateBase64Bytes(dataUrl) > maxBytes && currentQuality > 0.28) {
            currentQuality = Math.max(0.25, Number((currentQuality - 0.1).toFixed(2)));
            dataUrl = renderAtSize(currentW, currentH, currentQuality);
          }

          let scaleAttempts = 0;
          while (
            estimateBase64Bytes(dataUrl) > maxBytes &&
            Math.max(currentW, currentH) > 320 &&
            scaleAttempts < 4
          ) {
            scaleAttempts += 1;
            currentW = Math.round(currentW * 0.78);
            currentH = Math.round(currentH * 0.78);
            dataUrl = renderAtSize(currentW, currentH, currentQuality);
          }

          resolve(dataUrl);
        } catch (err) {
          reject(
            err instanceof Error ? err : new Error('Canvas context unavailable for image compression.')
          );
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  }
}

export function maskAccountNumber(accNo: string): string {
  if (!accNo) return '—';
  const clean = accNo.trim();
  if (clean.length <= 4) return clean;
  return `${'•'.repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}

export function isValidSafeImageUrl(url?: string | null): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('data:image/')
  );
}

export function isValidSafeVideoUrl(url?: string | null): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('data:video/')
  );
}

export function readVideoFileToDataUrl(file: File, maxSizeMb = 8): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('video/')) {
      reject(new Error('Please select a valid video file (MP4, WEBM, or MOV).'));
      return;
    }
    const maxBytes = maxSizeMb * 1024 * 1024;
    if (file.size > maxBytes) {
      reject(
        new Error(
          `Video file is too large (${(file.size / (1024 * 1024)).toFixed(1)} MB). Max ${maxSizeMb} MB allowed for direct upload, or paste a hosted video URL.`
        )
      );
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read the selected video file.'));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}

export function getUserDisplayId(uid: string): string {
  if (!uid) return '10091330';
  let hash = 0;
  for (let i = 0; i < uid.length; i++) {
    hash = (hash * 31 + uid.charCodeAt(i)) % 900000;
  }
  return String(10000000 + hash);
}

export function formatDecimal(value: number, digits = 2): string {
  const safe = Number.isFinite(value) ? value : 0;
  return safe.toLocaleString('en-IN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}
