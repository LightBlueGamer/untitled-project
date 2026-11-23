package presence

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAPIUsesPublicProfileAndFormatsActivity(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/home":
			_, _ = w.Write([]byte(`{"inviteUrl":"https://discord.com/oauth2/authorize?client_id=12345"}`))
		case "/api/players/67890":
			_, _ = w.Write([]byte(`{"level":42,"prestige":3,"experience":1234,"requiredXP":5600,"balance":9876543}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	api := API{BaseURL: server.URL, Client: server.Client()}

	id, err := api.ApplicationID(context.Background())
	if err != nil || id != "12345" {
		t.Fatalf("application ID = %q, error = %v", id, err)
	}
	profile, err := api.Player(context.Background(), "67890")
	if err != nil {
		t.Fatal(err)
	}
	activity := profile.Activity()
	if activity.Details != "Level 42 | Prestige 3" || activity.State != "XP 1,234/5,600 | $9,876,543" {
		t.Fatalf("unexpected activity: %+v", activity)
	}
}

func TestAPIRejectsMissingProfileDataAndInvalidIDs(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/home" {
			_, _ = w.Write([]byte(`{"inviteUrl":"https://example.com/?client_id=123"}`))
			return
		}
		if r.URL.Path == "/api/players/123" {
			_, _ = w.Write([]byte(`{"level":1,"prestige":0,"experience":0,"balance":0}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer server.Close()
	api := API{BaseURL: server.URL, Client: server.Client()}
	if _, err := api.ApplicationID(context.Background()); err == nil {
		t.Fatal("expected invalid invite URL to fail")
	}
	if _, err := api.Player(context.Background(), "../123"); err == nil {
		t.Fatal("expected invalid user ID to fail")
	}
	if _, err := api.Player(context.Background(), "123"); err == nil {
		t.Fatal("expected missing XP requirement to fail")
	}
	if _, err := api.Player(context.Background(), "456"); err == nil || !strings.Contains(err.Error(), "profile not found") {
		t.Fatalf("expected a helpful missing profile error, got %v", err)
	}
}
