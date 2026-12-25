module agent-browser-bridge/apps/cli

go 1.26.0

require (
	agent-browser-bridge/packages/protocol v0.0.0
	github.com/Microsoft/go-winio v0.6.4
	golang.org/x/sys v0.51.0
)

replace agent-browser-bridge/packages/protocol => ../../packages/protocol
