import os

SECRET_KEY = os.environ["DJANGO_SECRET_KEY"]
DEBUG = True
INSTALLED_APPS = ["django.contrib.admin", "rest_framework", "shop", "blog"]
ROOT_URLCONF = "mysite.urls"
