import tls from "node:tls";
import type { AddressInfo } from "node:net";
import { advertise, type Advertiser, type TvService } from "./mdns.js";

export const ANDROID_TV_TYPE = "_androidtvremote2._tcp";
export const FCAST_TYPE = "_fcast._tcp";
export const PAIRING_PORT = 6467;
export const FCAST_PORT = 46899;

/** Options for the mock TV server. */
export interface MockTvOptions {
  key: string;
  cert: string;
  /** 0 picks a free port (tests). */
  pairingPort?: number;
  name?: string;
  address?: string;
  /** Skip the multicast announcement (tests without a network). */
  noMdns?: boolean;
}

/** A running mock TV. */
export interface MockTv {
  pairingPort: number;
  services: TvService[];
  /** Announces _androidtvremote2._tcp and _fcast._tcp over mDNS (once; rejects when the socket cannot bind). */
  advertiseServices(): Promise<void>;
  close(): Promise<void>;
}

/** The two services a Kesher TV client looks for. */
export function tvServices(name: string, address: string, port: number): TvService[] {
  const host = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return [
    { type: ANDROID_TV_TYPE, instance: name, host, port, address, txt: [] },
    { type: FCAST_TYPE, instance: name, host, port: FCAST_PORT, address, txt: [] },
  ];
}

/** A TLS server that requests a client certificate, like the TV's pairing port. */
export async function startMockTv(opts: MockTvOptions): Promise<MockTv> {
  const server = tls.createServer({ key: opts.key, cert: opts.cert, requestCert: true, rejectUnauthorized: false }, (sock) => {
    sock.on("error", () => {});
    sock.on("data", (d) => sock.write(d));
  });
  await new Promise<void>((r) => server.listen(opts.pairingPort ?? PAIRING_PORT, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const services = tvServices(opts.name ?? "Kesher Mock TV", opts.address ?? "127.0.0.1", port);
  let adv: Advertiser | undefined;
  const tv: MockTv = {
    pairingPort: port,
    services,
    advertiseServices: async () => {
      if (adv) return;
      adv = await advertise(services);
    },
    close: async () => {
      await adv?.close();
      adv = undefined;
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
  if (!opts.noMdns) await tv.advertiseServices().catch(() => undefined);
  return tv;
}
