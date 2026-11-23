//go:build windows

package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"testing"
	"time"

	"github.com/Microsoft/go-winio"
	"prestigious-ledger-presence/internal/presence"
)

func TestDiscordPipeSupportsConcurrentReadAndWrite(t *testing.T) {
	prefix := fmt.Sprintf(`\\.\pipe\prestigious-presence-test-%d`, os.Getpid())
	listener, err := winio.ListenPipe(prefix+"-0", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	result := make(chan error, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			result <- err
			return
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
		read := func() ([]byte, error) {
			var header [8]byte
			if _, err := io.ReadFull(conn, header[:]); err != nil {
				return nil, err
			}
			size := binary.LittleEndian.Uint32(header[4:])
			if size > 1<<20 {
				return nil, fmt.Errorf("frame too large")
			}
			data := make([]byte, size)
			_, err := io.ReadFull(conn, data)
			return data, err
		}
		write := func(data []byte) error {
			frame := make([]byte, 8+len(data))
			binary.LittleEndian.PutUint32(frame[:4], 1)
			binary.LittleEndian.PutUint32(frame[4:8], uint32(len(data)))
			copy(frame[8:], data)
			_, err := conn.Write(frame)
			return err
		}
		if _, err := read(); err != nil {
			result <- err
			return
		}
		if err := write([]byte(`{"cmd":"DISPATCH","evt":"READY","data":{"user":{"id":"456"}}}`)); err != nil {
			result <- err
			return
		}
		payload, err := read()
		if err != nil {
			result <- err
			return
		}
		var request struct {
			Command string `json:"cmd"`
			Nonce   string `json:"nonce"`
		}
		if err := json.Unmarshal(payload, &request); err != nil || request.Command != "SET_ACTIVITY" {
			result <- fmt.Errorf("invalid activity request: %s (%v)", payload, err)
			return
		}
		response, _ := json.Marshal(map[string]string{"cmd": "SET_ACTIVITY", "nonce": request.Nonce})
		result <- write(response)
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, err := openDiscordPipe(ctx, prefix)
	if err != nil {
		t.Fatal(err)
	}
	rpc, userID, err := presence.Connect(ctx, conn, "123")
	if err != nil {
		t.Fatal(err)
	}
	defer rpc.Close()
	if userID != "456" {
		t.Fatalf("unexpected Discord user %q", userID)
	}
	time.Sleep(50 * time.Millisecond)
	if err := rpc.SetActivity(ctx, os.Getpid(), &presence.Activity{Details: "Level 1", State: "XP 0/100 | $0"}); err != nil {
		t.Fatal(err)
	}
	if err := <-result; err != nil {
		t.Fatal(err)
	}
}
