package org.acme;

import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
import org.eclipse.microprofile.rest.client.inject.RegisterRestClient;

@RegisterRestClient(configKey = "weather")
@Path("/forecast")
public interface WeatherClient {
    @GET
    Forecast get();
}
