// Command sidecar pairs a phone with this computer over a userspace Tailscale
// node (tsnet): a one-time QR code, an end-to-end encrypted tunnel, and no port
// opened on the router — the node only ever dials out.
//
// Three commands, one line of protocol:
//
//	serve   bring the node up, print one JSON line on stdout when ready, then
//	        serve: the loopback admin API for KesherAI and the tailnet tunnel
//	pair    ask the running serve for a one-time code
//	status  what the running serve reports
//
// See docs/guides/sidecar-tsnet.md for the whole flow.
package main

import (
	"fmt"
	"os"
)

// version is what `sidecar version` prints.
const version = "0.1.0"

func main() {
	if len(os.Args) < 2 {
		usage(os.Args[0])
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "serve":
		err = runServe(os.Args[2:])
	case "pair":
		err = runPair(os.Args[2:])
	case "status":
		err = runStatus(os.Args[2:])
	case "version":
		fmt.Println(version)
	default:
		usage(os.Args[0])
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "sidecar:", err)
		os.Exit(1)
	}
}

func usage(name string) {
	fmt.Fprintf(os.Stderr, `usage: %s <command> [flags]

Commands:
  serve    run the tunnel: the tsnet node, the loopback admin API, and the
           proxy that leads to KesherAI
  pair     mint a one-time code (talks to the running serve)
  status   what the running serve reports
  version  print the version

Environment:
  KESHER_SIDECAR_DIR         state folder (default: .kesher-sidecar)
  KESHER_CORE_URL            the local KesherAI server (default: http://127.0.0.1:7420)
  KESHER_TAILNET_AUTH_KEY    pre-authorized key for this node

`, name)
}
