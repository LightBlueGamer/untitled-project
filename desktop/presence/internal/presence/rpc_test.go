package presence

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"strings"
	"testing"
	"time"
)

func TestDiscordHandshakeAndActivity(t *testing.T) {
	client, server := net.Pipe()
	defer server.Close()
	result := make(chan error, 1)
	go func() {
		opcode, handshake, err := readFrame(server)
		if err != nil {
			result <- err
			return
		}
		if opcode != opHandshake || !bytes.Contains(handshake, []byte(`"client_id":"123"`)) {
			result <- fmt.Errorf("unexpected handshake: %d %s", opcode, handshake)
			return
		}
		if err := writeFrame(server, opFrame, []byte(`{"cmd":"DISPATCH","evt":"READY","data":{"user":{"id":"456"}}}`)); err != nil {
			result <- err
			return
		}
		if err := writeFrame(server, opPing, []byte("ping")); err != nil {
			result <- err
			return
		}
		var body []byte
		gotPong := false
		for i := 0; i < 2; i++ {
			opcode, payload, err := readFrame(server)
			if err != nil {
				result <- err
				return
			}
			switch opcode {
			case opPong:
				gotPong = string(payload) == "ping"
			case opFrame:
				body = payload
			default:
				result <- fmt.Errorf("unexpected opcode: %d", opcode)
				return
			}
		}
		if !gotPong || body == nil {
			result <- fmt.Errorf("missing pong or activity")
			return
		}
		var request struct {
			Command string `json:"cmd"`
			Nonce   string `json:"nonce"`
			Args    struct {
				PID      int      `json:"pid"`
				Activity Activity `json:"activity"`
			} `json:"args"`
		}
		if err := json.Unmarshal(body, &request); err != nil {
			result <- err
			return
		}
		if request.Command != "SET_ACTIVITY" || request.Args.PID != 1234 || request.Args.Activity.State != "XP 1/2 | $3" {
			result <- fmt.Errorf("unexpected activity request: %s", body)
			return
		}
		response, _ := json.Marshal(map[string]string{"cmd": "SET_ACTIVITY", "nonce": request.Nonce})
		result <- writeFrame(server, opFrame, response)
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	rpc, userID, err := Connect(ctx, client, "123")
	if err != nil || userID != "456" {
		t.Fatalf("connect user = %q, error = %v", userID, err)
	}
	defer rpc.Close()
	if err := rpc.SetActivity(ctx, 1234, &Activity{Details: "Level 1", State: "XP 1/2 | $3"}); err != nil {
		t.Fatal(err)
	}
	if err := <-result; err != nil {
		t.Fatal(err)
	}
}

func TestDiscordErrorsAreSurfaced(t *testing.T) {
	client, server := net.Pipe()
	defer server.Close()
	go func() {
		_, _, _ = readFrame(server)
		_ = writeFrame(server, opFrame, []byte(`{"cmd":"DISPATCH","evt":"READY","data":{"user":{"id":"456"}}}`))
		_, _, _ = readFrame(server)
		_ = writeFrame(server, opFrame, []byte(`{"cmd":"SET_ACTIVITY","evt":"ERROR","data":{"code":4006,"message":"Not authenticated"}}`))
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	rpc, _, err := Connect(ctx, client, "123")
	if err != nil {
		t.Fatal(err)
	}
	defer rpc.Close()
	if err := rpc.SetActivity(ctx, 1, &Activity{}); err == nil || !strings.Contains(err.Error(), "Not authenticated") {
		t.Fatalf("expected Discord error, got %v", err)
	}
}

func TestRejectsOversizedDiscordFrame(t *testing.T) {
	header := []byte{1, 0, 0, 0, 1, 0, 16, 0}
	if _, _, err := readFrame(bytes.NewReader(header)); err == nil {
		t.Fatal("expected oversized frame to fail")
	}
}

func TestBlockedDiscordWritesRespectDeadlines(t *testing.T) {
	client, server := net.Pipe()
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	started := time.Now()
	if _, _, err := Connect(ctx, client, "123"); err == nil {
		t.Fatal("expected blocked handshake to time out")
	}
	if time.Since(started) > time.Second {
		t.Fatal("blocked handshake exceeded its deadline")
	}
}

func TestBlockedActivityWriteRespectsDeadline(t *testing.T) {
	client, server := net.Pipe()
	defer server.Close()
	go func() {
		_, _, _ = readFrame(server)
		_ = writeFrame(server, opFrame, []byte(`{"cmd":"DISPATCH","evt":"READY","data":{"user":{"id":"456"}}}`))
	}()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	rpc, _, err := Connect(ctx, client, "123")
	if err != nil {
		t.Fatal(err)
	}
	defer rpc.Close()
	short, stop := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer stop()
	started := time.Now()
	if err := rpc.SetActivity(short, 1, &Activity{}); err == nil {
		t.Fatal("expected blocked activity write to time out")
	}
	if time.Since(started) > time.Second {
		t.Fatal("blocked activity write exceeded its deadline")
	}
}
