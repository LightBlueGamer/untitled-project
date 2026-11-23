package presence

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

type API struct {
	BaseURL string
	Client  *http.Client
}

type Profile struct {
	Level      uint64
	Prestige   uint64
	Experience uint64
	RequiredXP uint64
	Balance    uint64
}

type Activity struct {
	Details string `json:"details"`
	State   string `json:"state"`
}

func validID(id string) bool {
	if len(id) == 0 || len(id) > 20 {
		return false
	}
	for _, c := range id {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

func (a API) getJSON(ctx context.Context, path string, target any) error {
	base, err := url.Parse(a.BaseURL)
	if err != nil || base.Scheme == "" || base.Host == "" {
		return errors.New("invalid website address")
	}
	endpoint := base.ResolveReference(&url.URL{Path: path})
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return err
	}
	response, err := a.Client.Do(request)
	if err != nil {
		return fmt.Errorf("website request failed: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		if response.StatusCode == http.StatusNotFound && strings.HasPrefix(path, "/api/players/") {
			return errors.New("player profile not found; play the bot first")
		}
		return fmt.Errorf("website request failed (HTTP %d)", response.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(target); err != nil {
		return fmt.Errorf("invalid website response: %w", err)
	}
	return nil
}

func (a API) ApplicationID(ctx context.Context) (string, error) {
	var data struct {
		InviteURL string `json:"inviteUrl"`
	}
	if err := a.getJSON(ctx, "/api/home", &data); err != nil {
		return "", err
	}
	invite, err := url.Parse(data.InviteURL)
	if err != nil || invite.Scheme != "https" || invite.Hostname() != "discord.com" {
		return "", errors.New("website did not provide a valid Discord application ID")
	}
	id := invite.Query().Get("client_id")
	if !validID(id) {
		return "", errors.New("website did not provide a valid Discord application ID")
	}
	return id, nil
}

func (a API) Player(ctx context.Context, id string) (Profile, error) {
	if !validID(id) {
		return Profile{}, errors.New("Discord returned an invalid user ID")
	}
	var data struct {
		Level      *uint64 `json:"level"`
		Prestige   *uint64 `json:"prestige"`
		Experience *uint64 `json:"experience"`
		RequiredXP *uint64 `json:"requiredXP"`
		Balance    *uint64 `json:"balance"`
	}
	if err := a.getJSON(ctx, "/api/players/"+id, &data); err != nil {
		return Profile{}, err
	}
	if data.Level == nil || data.Prestige == nil || data.Experience == nil || data.RequiredXP == nil || data.Balance == nil || *data.Level == 0 || *data.RequiredXP == 0 {
		return Profile{}, errors.New("player profile is missing required statistics")
	}
	return Profile{*data.Level, *data.Prestige, *data.Experience, *data.RequiredXP, *data.Balance}, nil
}

func formatNumber(n uint64) string {
	s := strconv.FormatUint(n, 10)
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return s
}

func (p Profile) Activity() Activity {
	return Activity{
		Details: fmt.Sprintf("Level %s | Prestige %s", formatNumber(p.Level), formatNumber(p.Prestige)),
		State:   fmt.Sprintf("XP %s/%s | $%s", formatNumber(p.Experience), formatNumber(p.RequiredXP), formatNumber(p.Balance)),
	}
}
