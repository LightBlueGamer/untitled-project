//go:build windows

package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
	"unsafe"

	"github.com/Microsoft/go-winio"
	"github.com/getlantern/systray"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"prestigious-ledger-presence/internal/presence"
)

const (
	websiteURL   = "https://prestigious.mot-dnd.org"
	startupName  = "PrestigiousLedgerPresence"
	startupKey   = `Software\Microsoft\Windows\CurrentVersion\Run`
	refreshDelay = time.Minute
	retryDelay   = 20 * time.Second
)

//go:embed icon.ico
var icon []byte

var (
	user32       = windows.NewLazySystemDLL("user32.dll")
	messageBox   = user32.NewProc("MessageBoxW")
	shell32      = windows.NewLazySystemDLL("shell32.dll")
	shellExecute = shell32.NewProc("ShellExecuteW")
)

type settings struct {
	StartWithWindows bool `json:"startWithWindows"`
}

type application struct {
	api       presence.API
	ctx       context.Context
	cancel    context.CancelFunc
	refresh   chan struct{}
	done      chan struct{}
	status    *systray.MenuItem
	startup   *systray.MenuItem
	profile   *systray.MenuItem
	settings  settings
	config    string
	mu        sync.RWMutex
	profileID string
}

func showError(message string) {
	text, _ := windows.UTF16PtrFromString(message)
	title, _ := windows.UTF16PtrFromString("Prestigious Ledger Presence")
	messageBox.Call(0, uintptr(unsafe.Pointer(text)), uintptr(unsafe.Pointer(title)), 0x10)
}

func openURL(address string) error {
	operation, err := windows.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	target, err := windows.UTF16PtrFromString(address)
	if err != nil {
		return err
	}
	result, _, _ := shellExecute.Call(0, uintptr(unsafe.Pointer(operation)), uintptr(unsafe.Pointer(target)), 0, 0, 1)
	if result <= 32 {
		return fmt.Errorf("could not open website (Windows error %d)", result)
	}
	return nil
}

func loadSettings(path string) (settings, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return settings{StartWithWindows: true}, nil
	}
	if err != nil {
		return settings{}, err
	}
	var value struct {
		StartWithWindows *bool `json:"startWithWindows"`
	}
	if err := json.Unmarshal(data, &value); err != nil || value.StartWithWindows == nil {
		return settings{}, errors.New("invalid startup settings")
	}
	return settings{StartWithWindows: *value.StartWithWindows}, nil
}

func saveSettings(path string, value settings) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	return os.WriteFile(path, data, 0600)
}

func configureStartup(enabled bool) error {
	key, err := registry.OpenKey(registry.CURRENT_USER, startupKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer key.Close()
	if !enabled {
		err := key.DeleteValue(startupName)
		if errors.Is(err, registry.ErrNotExist) {
			return nil
		}
		return err
	}
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	return key.SetStringValue(startupName, `"`+executable+`"`)
}

func (a *application) setStartup(enabled bool) error {
	old := a.settings.StartWithWindows
	if err := configureStartup(enabled); err != nil {
		return fmt.Errorf("could not update Windows startup: %w", err)
	}
	if err := saveSettings(a.config, settings{StartWithWindows: enabled}); err != nil {
		if rollback := configureStartup(old); rollback != nil {
			return fmt.Errorf("could not save startup setting: %v; could not restore startup: %w", err, rollback)
		}
		return fmt.Errorf("could not save startup setting: %w", err)
	}
	a.settings.StartWithWindows = enabled
	if enabled {
		a.startup.Check()
	} else {
		a.startup.Uncheck()
	}
	return nil
}

func (a *application) setStatus(message string) {
	if a.ctx.Err() != nil {
		return
	}
	a.status.SetTitle("Status: " + message)
	tooltip := []rune("Prestigious Ledger: " + message)
	if len(tooltip) > 120 {
		tooltip = tooltip[:120]
	}
	systray.SetTooltip(string(tooltip))
}

func (a *application) setProfile(id string) {
	a.mu.Lock()
	a.profileID = id
	a.mu.Unlock()
	if id == "" {
		a.profile.Disable()
	} else {
		a.profile.Enable()
	}
}

func openDiscordPipe(ctx context.Context, prefix string) (net.Conn, error) {
	var lastErr error
	for i := 0; i < 10; i++ {
		attempt, cancel := context.WithTimeout(ctx, time.Second)
		pipe, err := winio.DialPipeContext(attempt, fmt.Sprintf("%s-%d", prefix, i))
		cancel()
		if err == nil {
			return pipe, nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if !errors.Is(err, os.ErrNotExist) {
			lastErr = err
		}
	}
	if lastErr != nil {
		return nil, fmt.Errorf("Discord pipe unavailable: %w", lastErr)
	}
	return nil, errors.New("Discord desktop not available; retrying")
}

func (a *application) connected() error {
	a.setStatus("Contacting website")
	id, err := a.api.ApplicationID(a.ctx)
	if err != nil {
		return err
	}
	a.setStatus("Connecting to Discord")
	pipe, err := openDiscordPipe(a.ctx, `\\.\pipe\discord-ipc`)
	if err != nil {
		return err
	}
	a.setStatus("Waiting for Discord")
	ctx, cancel := context.WithTimeout(a.ctx, 10*time.Second)
	rpc, userID, err := presence.Connect(ctx, pipe, id)
	cancel()
	if err != nil {
		return err
	}
	defer rpc.Close()
	a.setProfile(userID)
	defer a.setProfile("")

	for {
		a.setStatus("Loading player profile")
		profile, err := a.api.Player(a.ctx, userID)
		if err != nil {
			return err
		}
		activity := profile.Activity()
		a.setStatus("Updating Discord activity")
		ctx, cancel := context.WithTimeout(a.ctx, 10*time.Second)
		err = rpc.SetActivity(ctx, os.Getpid(), &activity)
		cancel()
		if err != nil {
			return err
		}
		a.setStatus(activity.Details)
		timer := time.NewTimer(refreshDelay)
		select {
		case <-timer.C:
		case <-a.refresh:
		case <-a.ctx.Done():
			timer.Stop()
			return a.ctx.Err()
		}
		timer.Stop()
	}
}

func (a *application) run() {
	defer close(a.done)
	for a.ctx.Err() == nil {
		err := a.connected()
		if a.ctx.Err() != nil {
			return
		}
		a.setStatus(err.Error())
		timer := time.NewTimer(retryDelay)
		select {
		case <-timer.C:
		case <-a.refresh:
		case <-a.ctx.Done():
			timer.Stop()
			return
		}
		timer.Stop()
	}
}

func main() {
	name, _ := windows.UTF16PtrFromString(`Local\PrestigiousLedgerPresence`)
	mutex, err := windows.CreateMutex(nil, false, name)
	if errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		if mutex != 0 {
			windows.CloseHandle(mutex)
		}
		showError("Prestigious Ledger Presence is already running. Check the system tray.")
		return
	}
	if err != nil {
		showError("Could not start: " + err.Error())
		return
	}
	defer windows.CloseHandle(mutex)

	configDir, err := os.UserConfigDir()
	if err != nil {
		showError("Could not find the settings folder: " + err.Error())
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	a := &application{
		api: presence.API{BaseURL: websiteURL, Client: &http.Client{
			Timeout: 15 * time.Second,
			CheckRedirect: func(request *http.Request, via []*http.Request) error {
				if len(via) >= 5 || request.URL.Scheme != "https" || request.URL.Hostname() != "prestigious.mot-dnd.org" {
					return errors.New("website redirected to an unexpected address")
				}
				return nil
			},
		}},
		ctx:     ctx,
		cancel:  cancel,
		refresh: make(chan struct{}, 1),
		done:    make(chan struct{}),
		config:  filepath.Join(configDir, "Prestigious Ledger Presence", "settings.json"),
	}
	systray.Run(func() {
		systray.SetIcon(icon)
		systray.SetTitle("Prestigious Ledger")
		a.status = systray.AddMenuItem("Status: Starting", "Current connection status")
		a.status.Disable()
		systray.AddSeparator()
		a.profile = systray.AddMenuItem("Open my profile", "Open your public profile")
		a.profile.Disable()
		site := systray.AddMenuItem("Open website", "Visit Prestigious Ledger")
		refresh := systray.AddMenuItem("Refresh now", "Refresh your Discord activity")
		a.startup = systray.AddMenuItemCheckbox("Start with Windows", "Launch automatically when you sign in", false)
		systray.AddSeparator()
		quit := systray.AddMenuItem("Quit", "Stop showing your activity")

		value, err := loadSettings(a.config)
		if err == nil {
			a.settings = value
			err = a.setStartup(value.StartWithWindows)
		}
		if err != nil {
			showError("Windows startup could not be configured: " + err.Error())
		}
		go a.run()
		go func() {
			for {
				select {
				case <-site.ClickedCh:
					if err := openURL(websiteURL); err != nil {
						showError(err.Error())
					}
				case <-a.profile.ClickedCh:
					a.mu.RLock()
					id := a.profileID
					a.mu.RUnlock()
					if id != "" {
						if err := openURL(websiteURL + "/leaderboard?id=" + id); err != nil {
							showError(err.Error())
						}
					}
				case <-refresh.ClickedCh:
					select {
					case a.refresh <- struct{}{}:
					default:
					}
				case <-a.startup.ClickedCh:
					if err := a.setStartup(!a.settings.StartWithWindows); err != nil {
						showError(err.Error())
					}
				case <-quit.ClickedCh:
					systray.Quit()
					return
				case <-a.ctx.Done():
					return
				}
			}
		}()
	}, func() {
		a.cancel()
		select {
		case <-a.done:
		case <-time.After(2 * time.Second):
		}
	})
}
