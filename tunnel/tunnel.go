// Optional Option B Go module for embedding ngrok-go directly into tunnel.aar.
// Build with:
//   go mod init vynarapro/tunnel
//   go get golang.ngrok.com/ngrok/v2
//   gomobile bind -target=android/arm64,android/arm -androidapi=29 -ldflags="-extldflags=-Wl,-z,max-page-size=16384" -o ../app/libs/tunnel.aar .
package tunnel

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"os"
	"strings"
	"sync"
	"time"

	"golang.ngrok.com/ngrok/v2"
)

const maxLogBytes = 6144

var (
	lifecycleMu sync.Mutex
	mu          sync.Mutex
	cancel      context.CancelFunc
	activeFwd   ngrok.EndpointForwarder
	activeAgent ngrok.Agent

	logMu  sync.Mutex
	logBuf strings.Builder
)

func init() {
	if _, err := os.Stat("/etc/resolv.conf"); err != nil {
		net.DefaultResolver = &net.Resolver{
			PreferGo: true,
			Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
				d := net.Dialer{Timeout: 5 * time.Second}
				conn, err := d.DialContext(ctx, network, "8.8.8.8:53")
				if err == nil {
					return conn, nil
				}
				return d.DialContext(ctx, network, "1.1.1.1:53")
			},
		}
	}
}

type ringLogWriter struct{}

func (ringLogWriter) Write(p []byte) (int, error) {
	appendLog(string(p))
	return len(p), nil
}

func resetLogs() {
	logMu.Lock()
	logBuf.Reset()
	logMu.Unlock()
}

func appendLog(s string) {
	trimmed := strings.TrimRight(s, "\r\n")
	if trimmed == "" {
		return
	}
	logMu.Lock()
	defer logMu.Unlock()
	if logBuf.Len() > 0 {
		logBuf.WriteByte('\n')
	}
	logBuf.WriteString(trimmed)
	if logBuf.Len() > maxLogBytes {
		cur := logBuf.String()
		keep := cur[len(cur)-maxLogBytes:]
		if idx := strings.IndexByte(keep, '\n'); idx >= 0 && idx+1 < len(keep) {
			keep = keep[idx+1:]
		}
		logBuf.Reset()
		logBuf.WriteString(keep)
	}
}

// GetLogs returns the buffered diagnostic log lines from the ngrok Go tunnel (~6 KB max).
func GetLogs() string {
	logMu.Lock()
	defer logMu.Unlock()
	return logBuf.String()
}

func closeSession(c context.CancelFunc, f ngrok.EndpointForwarder, a ngrok.Agent) {
	if c != nil {
		c()
	}
	if f != nil {
		_ = f.Close()
	}
	if a != nil {
		_ = a.Disconnect()
	}
}

// Start launches an ngrok forwarder from the user's static domain to http://127.0.0.1:8080.
func Start(authtoken string, domain string) error {
	_, err := StartWithURL(authtoken, domain)
	return err
}

// StartWithURL connects the ngrok agent, forwards the static domain to http://127.0.0.1:8080,
// and returns the live bound public URL.
func StartWithURL(authtoken string, domain string) (string, error) {
	lifecycleMu.Lock()
	defer lifecycleMu.Unlock()

	Stop()
	resetLogs()
	appendLog("START: initializing ngrok agent")

	ctx, c := context.WithCancel(context.Background())
	logger := slog.New(slog.NewTextHandler(ringLogWriter{}, &slog.HandlerOptions{
		Level: slog.LevelInfo,
	}))

	agent, err := ngrok.NewAgent(
		ngrok.WithAuthtoken(authtoken),
		ngrok.WithLogger(logger),
		ngrok.WithEventHandler(func(e ngrok.Event) {
			switch v := e.(type) {
			case *ngrok.EventAgentConnectSucceeded:
				appendLog("EVENT: agent connect succeeded")
			case ngrok.EventAgentConnectSucceeded:
				appendLog("EVENT: agent connect succeeded")
			case *ngrok.EventAgentDisconnected:
				appendLog(fmt.Sprintf("EVENT: agent disconnected: %v", v.Error))
			case ngrok.EventAgentDisconnected:
				appendLog(fmt.Sprintf("EVENT: agent disconnected: %v", v.Error))
			}
		}),
	)
	if err != nil {
		c()
		appendLog(fmt.Sprintf("ERROR: agent init failed: %v", err))
		return "", fmt.Errorf("ngrok agent init failed: %w", err)
	}

	if err := agent.Connect(ctx); err != nil {
		c()
		_ = agent.Disconnect()
		appendLog(fmt.Sprintf("ERROR: agent connect failed: %v", err))
		return "", fmt.Errorf("ngrok connect failed: %w", err)
	}
	appendLog("CONNECTED: agent session established")

	var opts []ngrok.EndpointOption
	d := strings.TrimSpace(domain)
	if d != "" {
		if !strings.Contains(d, "://") {
			d = "https://" + d
		}
		opts = append(opts, ngrok.WithURL(d))
	}

	fwd, err := agent.Forward(ctx, ngrok.WithUpstream("http://127.0.0.1:8080"), opts...)
	if err != nil {
		c()
		_ = agent.Disconnect()
		appendLog(fmt.Sprintf("ERROR: forward failed: %v", err))
		return "", fmt.Errorf("ngrok forward failed: %w", err)
	}

	boundURL := d
	if u := fwd.URL(); u != nil {
		boundURL = u.String()
	}
	appendLog(fmt.Sprintf("FORWARDING: %s -> http://127.0.0.1:8080", boundURL))

	mu.Lock()
	cancel = c
	activeFwd = fwd
	activeAgent = agent
	mu.Unlock()

	go func(f ngrok.EndpointForwarder) {
		<-f.Done()
		appendLog("ENDPOINT STOPPED")
	}(fwd)

	return boundURL, nil
}

// Stop tears down the active ngrok forwarder and agent synchronously so the domain releases immediately.
func Stop() {
	mu.Lock()
	c, f, a := cancel, activeFwd, activeAgent
	cancel = nil
	activeFwd = nil
	activeAgent = nil
	mu.Unlock()
	closeSession(c, f, a)
}
