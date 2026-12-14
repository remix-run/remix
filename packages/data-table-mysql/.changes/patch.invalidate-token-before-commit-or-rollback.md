Remove transaction tokens from the active transaction registry before awaiting `COMMIT` or `ROLLBACK`, preventing concurrent queries from pipelining behind transaction close onto a pooled connection.
