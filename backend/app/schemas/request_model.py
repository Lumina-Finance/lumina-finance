"""The base of every model a request body is read into"""

from pydantic import BaseModel, ConfigDict


class RequestModel(BaseModel):
    """A request body, or an object inside one, that refuses a field it doesn't list

    The app sends only the fields a model lists, so any other field came from somewhere else, and
    dropping it would answer a request the sender didn't mean. A model an answer also uses stays off
    this base, since an app would then refuse an answer with a field added after that app was built
    """

    model_config = ConfigDict(extra="forbid")
