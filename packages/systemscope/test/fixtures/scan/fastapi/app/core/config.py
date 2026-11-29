from pydantic_settings import BaseSettings

API_V1_STR = "/api/v1"


class Settings(BaseSettings):
    ADMIN_PREFIX: str = "/admin"


settings = Settings()
