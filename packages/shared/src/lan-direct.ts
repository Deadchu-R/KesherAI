/**
 * LAN Direct mode: watches on home Wi-Fi connect directly to KesherAI desktop over TLS/mTLS and fall back seamlessly
 * to phone proxy when away. Uses Bonjour/mDNS for discovery and mutual TLS for authentication.
 */

/** The status of the LAN direct connection from the watch's perspective. */
export interface LanDirectStatus {
  /** Whether LAN direct mode is enabled on the desktop. */
  enabled: boolean;
  /** The desktop's local IP address (for mDNS/Bonjour advertisement). */
  localIp?: string;
  /** The port the LAN server listens on. */
  port: number;
  /** Whether the watch is currently connected via LAN direct. */
  connected: boolean;
  /** When the last successful LAN connection was made (epoch ms). */
  lastConnectedAt?: number;
}

/** Configuration for LAN direct mode. */
export interface LanDirectConfig {
  /** Whether LAN direct mode is enabled. */
  enabled: boolean;
  /** Port for the LAN server (default 8443). */
  port: number;
  /** Whether to advertise via mDNS/Bonjour. */
  advertise: boolean;
  /** Service name for mDNS (default "KesherAI"). */
  serviceName: string;
}

/** Default LAN direct configuration. */
export const DEFAULT_LAN_DIRECT_CONFIG: LanDirectConfig = {
  enabled: false,
  port: 8443,
  advertise: true,
  serviceName: "KesherAI",
};

/** A sealed message sent over the LAN direct channel (same format as hub messages). */
export interface LanDirectMessage {
  /** Message type: approval, status update, task result, etc. */
  type: string;
  /** The encrypted payload. */
  data: string;
  /** Timestamp (epoch ms). */
  ts: number;
  /** Unique message ID for deduplication. */
  id: string;
}

/** Result of checking if the desktop is reachable on the local network. */
export interface LanReachabilityCheck {
  /** Whether the desktop was found on the local network. */
  reachable: boolean;
  /** The IP address where it was found (if reachable). */
  ip?: string;
  /** How long the check took (ms). */
  latencyMs?: number;
}