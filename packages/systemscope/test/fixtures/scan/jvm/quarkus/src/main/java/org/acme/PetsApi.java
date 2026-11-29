package org.acme;

import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;

@Path("/pets")
public interface PetsApi {
    @GET
    @Path("/{id}")
    Pet get(@PathParam("id") long id);
}
