# Discovery: Ruby, PHP, Elixir and .NET

The scanner reads `Gemfile` and `Gemfile.lock`, `composer.json`, `mix.exs` and `mix.lock`, and `*.csproj` files for **tech and versions**, **Rails** routes from `config/routes.rb` and the files it draws, **Laravel** routes, **Phoenix** routes, and **ASP.NET Core** routes: Minimal APIs (`MapGet`…, `MapMethods`, `MapGroup`, route-mapping extension methods, `UsePathBase`) and attribute-routed controllers (`[Route]` with `[controller]`, `[action]` and `[area]`, `[HttpGet("{id:int}")]`, `~/` absolute routes). Conventional MVC routes (`MapControllerRoute`) are not read: check those by hand.

## Ruby on Rails

- Routes are in `config/routes.rb`. `resources :orders` makes seven routes: `GET /orders` (index), `GET /orders/{id}` (show), `POST /orders` (create), `PATCH` and `PUT /orders/{id}` (update), `DELETE /orders/{id}` (destroy), plus `new` and `edit` for HTML apps. `only:` and `except:` narrow them; `namespace :api` and `scope "/v1"` add prefixes; nested `resources` add `/orders/{order_id}/items`.
- The scanner reads all of this, `concern`s, `member` and `collection` blocks, `mount` and `draw(:name)` included, and leaves out `new` and `edit` in API-only apps. It cannot follow routes made in a loop (`%w(...).each { |path| get path }`) or by gems such as Devise: check those by hand.
- `rails routes` lists them all, but it boots the app: run it only if the user agrees.
- Arrows: `config/database.yml` (database), `config/cable.yml` and Sidekiq settings (Redis), `ActiveJob` classes and `perform_later` (queue), `Faraday` or `Net::HTTP` (http).

## Elixir: Phoenix

- Routes are in the router, `lib/<app>_web/router.ex`. `resources "/orders", OrderController` makes `GET /orders`, `GET /orders/{id}`, `POST /orders`, `PATCH` and `PUT /orders/{id}`, `DELETE /orders/{id}`, plus `new` and `edit`; `only:`, `except:` and `singleton: true` change them, and nested `resources` add `/orders/{order_id}/items`. `scope "/api"` adds a prefix; `pipe_through` and pipelines add none.
- The scanner reads all of this, `live` routes (a `GET`) and `forward` included. It does not guess a path built at runtime (`"/#{@version}/items"`): check those by hand.
- `mix phx.routes` lists them all, but it compiles the app: run it only if the user agrees.
- Arrows: `Ecto` repos and `config/*.exs` (database: Postgrex, MyXQL), `Redix` (Redis), `Oban` (jobs in Postgres), `Broadway` producers (RabbitMQ, Kafka), `Req`, `Tesla` or `Finch` (http).

## PHP: Laravel

- Routes are in `routes/api.php` (prefixed with `/api`) and `routes/web.php`: `Route::get('/x', ...)`, `Route::apiResource('orders', OrderController::class)` (index, store, show, update, destroy), `Route::prefix('v1')->group(...)`.
- The scanner reads `Route::` chains (verbs, `match`, `any`, `view`, `redirect`, resources with `only` and `except`, nested `photos.comments`), groups with closures, `prefix` or `['prefix' => …]`, `require`d files, and the files `bootstrap/app.php` (`withRouting`, `apiPrefix`, `health`) or `RouteServiceProvider` load with their prefixes. Paths built in loops or from interpolated strings cannot be read: check those by hand.
- `php artisan route:list` lists them, but it boots the app: ask first.
- Arrows: `config/database.php` and `.env.example` names (database), `config/queue.php` (queue), `Http::get` or Guzzle (http).

## .NET: ASP.NET Core

- Minimal APIs: `app.MapGet("/x", ...)`, `var group = app.MapGroup("/v1")`, then `group.MapPost(...)`.
- Controllers: `[ApiController]` classes with `[Route("api/[controller]")]` (`[controller]` is the class name without `Controller`), and `[HttpGet("{id}")]`, `[HttpPost]` on actions.
- Arrows: `appsettings.json` connection strings (names only), `AddDbContext` (database), `IHttpClientFactory` and typed clients (http), `StackExchange.Redis` (redis), MassTransit or `RabbitMQ.Client` (amqp).
