import { ApiClient } from './apiClient';

/**
 * Web Audio API synthesize alert chime (Zero external audio assets)
 */
class AlertSoundEngine {
  constructor() {
    this.audioCtx = null;
  }

  getAudioContext() {
    if (!this.audioCtx && typeof window !== 'undefined') {
      const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
      if (AudioCtxClass) {
        this.audioCtx = new AudioCtxClass();
      }
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => { });
    }
    return this.audioCtx;
  }

  playIncomingOrderChime() {
    try {
      const ctx = this.getAudioContext();
      if (!ctx) return;

      const now = ctx.currentTime;

      // Note 1: E5 (659.25 Hz)
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(659.25, now);
      gain1.gain.setValueAtTime(0, now);
      gain1.gain.linearRampToValueAtTime(0.35, now + 0.05);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start(now);
      osc1.stop(now + 0.35);

      // Note 2: A5 (880 Hz)
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(880, now + 0.12);
      gain2.gain.setValueAtTime(0, now + 0.12);
      gain2.gain.linearRampToValueAtTime(0.4, now + 0.18);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
      osc2.connect(gain2);
      gain2.connect(ctx.destination);
      osc2.start(now + 0.12);
      osc2.stop(now + 0.65);
    } catch {
      // Audio playback suppressed by browser policy
    }
  }
}

export const alertSoundEngine = new AlertSoundEngine();

/**
 * Cross-Tab and Real-Time Dispatch Broadcast Coordinator
 */
class DispatchRealtimeService {
  constructor() {
    this.channelName = 'logistics_dispatch_channel';
    this.channel = null;
    this.ws = null;
    this.listeners = new Set();
    this.initBroadcastChannel();
    this.initWebSocketListener();
  }

  initBroadcastChannel() {
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      try {
        this.channel = new BroadcastChannel(this.channelName);
        this.channel.onmessage = (event) => {
          this.handleChannelMessage(event.data);
        };
      } catch {
        this.channel = null;
      }
    }
  }

  initWebSocketListener() {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    try {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${proto}//${window.location.host}/ws/tracking`);
      this.ws = socket;
      socket.onopen = () => {
        if (this.hasConnectedOnce) {
          this.notifyListeners({ type: 'WS_RECONNECTED', timestamp: Date.now() });
        }
        this.hasConnectedOnce = true;
      };
      socket.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(evt.data);
          this.handleChannelMessage(parsed);
        } catch {
          // Ignore non-JSON WS keepalives
        }
      };
      socket.onclose = () => {
        if (this.ws === socket) this.ws = null;
        if (!this.reconnectTimer) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.initWebSocketListener();
          }, 3000);
        }
      };
      socket.onerror = () => {
        // Fallback to HTTP polling silently
      };
    } catch {
      this.ws = null;
    }
  }

  handleChannelMessage(data) {
    if (!data || !data.type) return;
    this.notifyListeners(data);
  }

  subscribe(callback) {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  notifyListeners(event) {
    this.listeners.forEach((listener) => {
      try {
        listener(event);
      } catch (err) {
        console.error('DispatchRealtimeService listener error:', err);
      }
    });
  }

  broadcast(message) {
    // Notify local listeners
    this.notifyListeners(message);
    // Broadcast to peer tabs
    if (this.channel) {
      try {
        this.channel.postMessage(message);
      } catch {
        // Channel post failed
      }
    }
  }

  /**
   * Broadcast a newly created pending order
   */
  broadcastNewOrder(order) {
    this.broadcast({
      type: 'ORDER_BROADCAST',
      orderId: order.id,
      order,
      timestamp: Date.now(),
    });
  }

  /**
   * Broadcast order acceptance (dismisses pop-up across all driver tabs)
   */
  broadcastOrderAccepted(orderId, driverId, orderData = null) {
    this.broadcast({
      type: 'ORDER_ACCEPTED',
      orderId,
      driverId,
      orderData,
      timestamp: Date.now(),
    });
  }

  /**
   * Broadcast order cancellation (dismisses pop-up)
   */
  broadcastOrderCancelled(orderId) {
    this.broadcast({
      type: 'ORDER_CANCELLED',
      orderId,
      timestamp: Date.now(),
    });
  }

  /**
   * Fetch pending broadcast orders matching driver's vehicle tier
   */
  async fetchPendingBroadcasts(driverCoords = null) {
    const params = new URLSearchParams();
    if (driverCoords?.lat && driverCoords?.lng) {
      params.append('lat', driverCoords.lat);
      params.append('lng', driverCoords.lng);
    }
    const queryString = params.toString() ? `?${params.toString()}` : '';
    return await ApiClient.get(`/api/dispatch/broadcast/pending${queryString}`);
  }

  /**
   * Atomic ride acceptance ("First-Accept Wins")
   */
  async acceptOrderAtomic(orderId) {
    try {
      const res = await ApiClient.post(`/api/orders/${orderId}/accept`);
      if (res.success && res.confirmed) {
        // Broadcast to all tabs to dismiss popups
        this.broadcastOrderAccepted(orderId, res.data.assignedDriverId, res.data);
        return {
          success: true,
          confirmed: true,
          data: res.data,
        };
      }
      return res;
    } catch (err) {
      if (
        (err.statusCode === 409 || err.message?.includes('already accepted') || err.message?.includes('409')) &&
        !err.message?.toLowerCase().includes('active order')
      ) {
        // Broadcast dismissal on conflict so other tabs also clear
        this.broadcastOrderAccepted(orderId, null, null);
        return {
          success: false,
          conflict: true,
          error: 'This order was accepted by another driver.',
        };
      }
      throw err;
    }
  }

  /**
   * Cancel order
   */
  async cancelOrder(orderId) {
    const res = await ApiClient.post(`/api/orders/${orderId}/cancel`);
    if (res.success) {
      this.broadcastOrderCancelled(orderId);
    }
    return res;
  }
}

export const dispatchRealtime = new DispatchRealtimeService();
