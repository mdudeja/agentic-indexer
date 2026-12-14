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
