package presence

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"sync"
	"sync/atomic"
	"time"
)

const (
	opHandshake = 0
	opFrame     = 1
	opClose     = 2
	opPing      = 3
	opPong      = 4
	maxFrame    = 1 << 20
)

type rpcMessage struct {
	Command string          `json:"cmd"`
	Event   string          `json:"evt"`
	Nonce   string          `json:"nonce"`
	Data    json.RawMessage `json:"data"`
}

type RPC struct {
	stream net.Conn
	mu     sync.Mutex
	frames chan rpcMessage
	done   chan struct{}
	err    error
	seq    atomic.Uint64
}

func writeFrame(writer io.Writer, opcode uint32, payload []byte) error {
	if len(payload) > maxFrame {
		return errors.New("Discord frame is too large")
	}
	buffer := make([]byte, 8+len(payload))
	binary.LittleEndian.PutUint32(buffer[0:4], opcode)
	binary.LittleEndian.PutUint32(buffer[4:8], uint32(len(payload)))
	copy(buffer[8:], payload)
	for len(buffer) > 0 {
		n, err := writer.Write(buffer)
		if err != nil {
			return err
		}
		if n == 0 {
			return io.ErrShortWrite
		}
		buffer = buffer[n:]
	}
	return nil
}

func readFrame(reader io.Reader) (uint32, []byte, error) {
	var header [8]byte
	if _, err := io.ReadFull(reader, header[:]); err != nil {
		return 0, nil, err
	}
	size := binary.LittleEndian.Uint32(header[4:])
	if size > maxFrame {
		return 0, nil, errors.New("Discord frame is too large")
	}
	body := make([]byte, size)
	_, err := io.ReadFull(reader, body)
	return binary.LittleEndian.Uint32(header[:4]), body, err
}

func (r *RPC) write(ctx context.Context, opcode uint32, payload []byte) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	deadline, ok := ctx.Deadline()
	if !ok {
		deadline = time.Now().Add(10 * time.Second)
	}
	if err := r.stream.SetWriteDeadline(deadline); err != nil {
		return fmt.Errorf("could not set Discord write deadline: %w", err)
	}
	return writeFrame(r.stream, opcode, payload)
}

func (r *RPC) readLoop() {
	defer close(r.done)
	for {
		opcode, data, err := readFrame(r.stream)
		if err != nil {
			r.err = err
			return
		}
		switch opcode {
		case opPing:
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			err := r.write(ctx, opPong, data)
			cancel()
			if err != nil {
				r.err = err
				return
			}
		case opFrame:
			var message rpcMessage
			if err := json.Unmarshal(data, &message); err != nil {
				r.err = fmt.Errorf("invalid Discord response: %w", err)
				return
			}
			select {
			case r.frames <- message:
			default:
				r.err = errors.New("too many unhandled Discord events")
				return
			}
		case opClose:
			r.err = fmt.Errorf("Discord closed the connection: %s", string(data))
			return
		default:
			r.err = fmt.Errorf("unexpected Discord opcode %d", opcode)
			return
		}
	}
}

func (r *RPC) receive(ctx context.Context) (rpcMessage, error) {
	select {
	case message := <-r.frames:
		if message.Event == "ERROR" {
			var data struct {
				Message string `json:"message"`
				Code    int    `json:"code"`
			}
			if err := json.Unmarshal(message.Data, &data); err != nil {
				return rpcMessage{}, fmt.Errorf("invalid Discord error response: %w", err)
			}
			return rpcMessage{}, fmt.Errorf("Discord error %d: %s", data.Code, data.Message)
		}
		return message, nil
	case <-r.done:
		return rpcMessage{}, fmt.Errorf("Discord connection lost: %w", r.err)
	case <-ctx.Done():
		return rpcMessage{}, ctx.Err()
	}
}

func Connect(ctx context.Context, stream net.Conn, clientID string) (*RPC, string, error) {
	if !validID(clientID) {
		stream.Close()
		return nil, "", errors.New("invalid Discord application ID")
	}
	rpc := &RPC{stream: stream, frames: make(chan rpcMessage, 16), done: make(chan struct{})}
	handshake, err := json.Marshal(map[string]any{"v": 1, "client_id": clientID})
	if err != nil {
		stream.Close()
		return nil, "", err
	}
	if err := rpc.write(ctx, opHandshake, handshake); err != nil {
		stream.Close()
		return nil, "", fmt.Errorf("Discord handshake failed: %w", err)
	}
	go rpc.readLoop()
	message, err := rpc.receive(ctx)
	if err != nil {
		stream.Close()
		return nil, "", err
	}
	if message.Command != "DISPATCH" || message.Event != "READY" {
		stream.Close()
		return nil, "", errors.New("Discord did not send a READY event")
	}
	var data struct {
		User struct {
			ID string `json:"id"`
		} `json:"user"`
	}
	if err := json.Unmarshal(message.Data, &data); err != nil || !validID(data.User.ID) {
		stream.Close()
		return nil, "", errors.New("Discord did not provide a valid signed-in user")
	}
	return rpc, data.User.ID, nil
}

func (r *RPC) SetActivity(ctx context.Context, pid int, activity *Activity) error {
	nonce := fmt.Sprintf("%d", r.seq.Add(1))
	payload, err := json.Marshal(map[string]any{
		"cmd": "SET_ACTIVITY", "nonce": nonce,
		"args": map[string]any{"pid": pid, "activity": activity},
	})
	if err != nil {
		return err
	}
	if err := r.write(ctx, opFrame, payload); err != nil {
		return fmt.Errorf("could not update Discord activity: %w", err)
	}
	for {
		message, err := r.receive(ctx)
		if err != nil {
			return err
		}
		if message.Nonce == nonce && message.Command == "SET_ACTIVITY" {
			return nil
		}
	}
}

func (r *RPC) Close() error {
	return r.stream.Close()
}
