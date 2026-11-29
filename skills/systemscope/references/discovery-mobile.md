# Discovery: mobile apps

A mobile app is a node of its own (`kind: mobile`), usually in the `clients` group. It has no endpoints; it has arrows to the services it calls.

| app | where its calls are | where the server address comes from |
|---|---|---|
| React Native | `fetch`, `axios.create({ baseURL })`, a generated API client | `app.config.ts`, `react-native-config`, `.env` names |
| Flutter | `Dio(BaseOptions(baseUrl: …))`, `http.get`, Retrofit-style annotated clients | `--dart-define` names, flavors, a config Dart file |
| Android (Kotlin) | Retrofit interfaces (`@GET("users/{id}")`), OkHttp | `BuildConfig` fields, `gradle.properties` names |
| iOS (Swift) | `URLSession`, Alamofire | `Info.plist` keys, `.xcconfig` names |

For each call, find the matching endpoint on the server, and add one arrow per server, `{ to: api, protocol: http, evidence: "<file:line>" }`, rather than one per endpoint. If the app talks to Firebase, Supabase or another platform directly, add that platform as an `external` node and an arrow to it.
