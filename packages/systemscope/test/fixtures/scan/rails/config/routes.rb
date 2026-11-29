Rails.application.routes.draw do
  # Health check for load balancers. get "/not-a-route" in a comment is not one.
  get "up" => "rails/health#show", as: :rails_health_check

  root "pages#home"

  concern :commentable do
    resources :comments, only: [:index, :create]
  end

  resources :articles, concerns: :commentable do
    member do
      post :publish
    end
    collection do
      get :search
    end
    resources :tags, only: %i[index destroy]
    get "preview", on: :member
  end

  resource :profile, only: [:show, :update]

  namespace :admin do
    resources :users, except: [:new, :edit, :destroy], param: :slug do
      resources :keys, only: [:index]
    end
    root to: "dashboard#index"
  end

  scope "/v1" do
    match "ping", to: "status#ping", via: [:get, :head]
  end

  scope module: "api", path: "api" do
    resources :orders,
      only: [:show]
  end

  if Rails.env.development?
    mount LetterOpenerWeb::Engine, at: "/letters"
  end

  mount Sidekiq::Web => "/sidekiq"

  draw(:legacy)
end
