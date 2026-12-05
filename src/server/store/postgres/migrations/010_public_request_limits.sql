CREATE TABLE public_request_limit (
  bucket text NOT NULL,
  window_start bigint NOT NULL,
  hits integer NOT NULL CHECK (hits > 0),
  PRIMARY KEY (bucket, window_start)
);

CREATE INDEX public_request_limit_window ON public_request_limit (window_start);
