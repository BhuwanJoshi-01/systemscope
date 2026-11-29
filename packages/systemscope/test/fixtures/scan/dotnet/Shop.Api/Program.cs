var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
var app = builder.Build();

app.UsePathBase("/shop");

// app.MapGet("/commented", () => "no");
app.MapGet("/health", () => Results.Ok("healthy"));

var api = app.MapGroup("/api");
var todos = api.MapGroup("/todos").WithTags("Todos");
todos.MapGet("/", () => Results.Ok());
todos.MapGet("/{id:int}", (int id) => Results.Ok(id));
todos.MapPost("/", () => Results.Created());
todos.MapMethods("/{id}", new[] { "PUT", "PATCH" }, () => Results.NoContent());

app.MapGroup("/api/orders").MapOrdersApi();
app.MapControllers();
app.Run();
