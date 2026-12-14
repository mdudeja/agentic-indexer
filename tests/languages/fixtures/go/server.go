package server

import (
	"fmt"
	chi "github.com/go-chi/chi/v5"
	"example.com/app/internal/store"
	_ "embed"
)

// MaxConns limits connections.
const MaxConns = 10

var debug = false

// Server serves HTTP.
type Server struct {
	store.Base
	Addr string
	db   *store.DB
}

type Handler interface {
	Serve(w Writer) error
}

// Start runs the server.
func (s *Server) Start() error {
	port := os.Getenv("PORT")
	r := chi.NewRouter()
	cfg := Config{Port: port}
	fmt.Println(MaxConns, cfg)
	return s.db.Open(store.DefaultPath)
}

func helper(s *Server) {
	run(s.Start, cfg.Limits.MaxConns)
}

// audit uses package-level names from this file (debug) and a sibling file (names,
// maxRetries) as values; its parameters, range variables and closure parameter are locals.
func audit(count int) {
	record(debug, count)
	for i, name := range names {
		record(i, name, maxRetries)
	}
	handler := func(limit int) { record(limit, debug) }
	handler(1)
}
