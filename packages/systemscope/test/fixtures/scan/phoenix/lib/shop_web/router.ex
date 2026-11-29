defmodule ShopWeb.Router do
  use ShopWeb, :router

  pipeline :api do
    plug :accepts, ["json"]
  end

  # Health check for the load balancer: "GET /health" in a comment is not a route.
  scope "/", ShopWeb do
    get "/health", HealthController, :index
    live "/dashboard", DashboardLive, :index
  end

  scope "/api", ShopWeb do
    pipe_through :api

    get "/products", ProductController, :index
    get "/products/:id", ProductController, :show
    post "/orders",
         OrderController,
         :create
    resources "/users", UserController, only: [:index, :show] do
      resources "/posts", PostController, except: [:new, :edit, :delete]
    end

    scope "/admin", Admin, as: :admin do
      put "/settings", SettingsController, :update
      forward "/jobs", Oban.Web.Router
    end
  end

  if Application.compile_env(:shop, :dev_routes) do
    scope "/dev" do
      get "/mailbox", Plug.Swoosh.MailboxPreview, []
    end
  end
end
