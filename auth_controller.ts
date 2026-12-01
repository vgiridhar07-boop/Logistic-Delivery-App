/**
 * Production-Hardened Authentication Controller Specification
 * Covers: Input Sanitization, Device Detection, Rate Limiting, Brute-Force Lockouts,
 * JWT Session Registry & Remote Revocation
 */

export interface LoginRequestPayload {
  email: string;
  password: string;
  website?: string; // Honeypot decoy field
  screenWidth?: number;
  hasTouch?: boolean;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface SessionMetadata {
  sessionId: string;
  userId: string;
  deviceType: 'mobile' | 'tablet' | 'desktop';
  osName: string;
  clientName: string;
  ipAddress: string;
  loginTime: string;
  lastActiveTime: string;
  isRevoked: boolean;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: 'customer' | 'driver' | 'admin';
  isActive: boolean;
}

export interface LoginResponse {
  success: boolean;
  user: UserProfile;
  tokens: AuthTokens;
  session: SessionMetadata;
  message?: string;
  error?: string;
}

/**
 * Sanitizes and normalizes incoming login credentials
 */
export function normalizeLoginPayload(payload: LoginRequestPayload): {
  cleanEmail: string;
  plainPassword: string;
  isBotTrapTriggered: boolean;
} {
  const isBotTrapTriggered = Boolean(payload.website && payload.website.trim().length > 0);
  const cleanEmail = (payload.email || '').trim().toLowerCase();
  const plainPassword = payload.password || '';

  if (!cleanEmail || !plainPassword) {
    throw new Error('Email and password are required');
  }

  return {
    cleanEmail,
    plainPassword,
    isBotTrapTriggered,
  };
}

