package main

import (
	"context"
	"fmt"
	"log"
	"net"
	"net/netip"

	"tailscale.com/tsnet"
)

// node is the userspace Tailscale node: it dials out to the tailnet and never
// listens on the router, so the phone can reach this computer from anywhere
// without a port being opened — the WireGuard layer of the tailnet is the
// tunnel, and it is end-to-end encrypted.
type node struct {
	server *tsnet.Server
	ip     netip.Addr
	ln     net.Listener
}

// startNode brings the node up and listens on its tailnet address.
//
// @param ctx - Ends the connection when the sidecar is stopped.
// @param cfg - The folder to keep the profile in, the node's name, and the port.
// @returns The node, its tailnet address and its listener, or the reason it failed.
func startNode(ctx context.Context, cfg serveConfig) (*node, error) {
	s := &tsnet.Server{
		Dir:      cfg.dir,
		Hostname: cfg.hostname,
		AuthKey:  cfg.authKey,
		Logf:     func(format string, args ...any) { log.Printf("tsnet: "+format, args...) },
	}
	ip, err := s.Up(ctx)
	if err != nil {
		_ = s.Close()
		return nil, fmt.Errorf("tailscale up: %w", err)
	}
	// ListenTCP binds to the tailnet address only: nothing is reachable from the
	// home network or from the internet by itself.
	ln, err := s.ListenTCP(ctx, "tcp", fmt.Sprintf(":%d", cfg.tailnetPort))
	if err != nil {
		_ = s.Close()
		return nil, fmt.Errorf("listen on the tailnet: %w", err)
	}
	return &node{server: s, ip: ip, ln: ln}, nil
}

// url is where the phone reaches the tunnel. Plain http is enough: everything
// between the two ends is already encrypted by WireGuard, and `http` to a
// tailnet address is accepted by the phone app's link check.
//
// @param port - The port the node listens on inside the tailnet.
// @returns The address, e.g. `http://100.64.1.2:8443`.
func (n *node) url(port int) string {
	return fmt.Sprintf("http://%s:%d", n.ip, port)
}

// close drops the node from the tailnet.
func (n *node) close() error {
	return n.server.Close()
}
