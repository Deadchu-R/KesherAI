module kesherai/sidecar

go 1.23

// The tailnet node. After any change here: `go mod tidy` (it needs the network
// once, to fetch tailscale.com and its go.sum).
require tailscale.com v1.80.0
