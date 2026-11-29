get "old-home", to: redirect("/")
delete "sessions/:id(.:format)", to: "sessions#destroy"
