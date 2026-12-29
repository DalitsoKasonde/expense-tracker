FROM golang:1.25-alpine AS build
WORKDIR /src

COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -o /out/api ./cmd/api
RUN CGO_ENABLED=0 GOOS=linux go build -o /out/adminctl ./cmd/adminctl

FROM alpine:3.22
# Named by version because pg_dump refuses a server newer than itself, and then no
# backup can be made. Keep it at least at the version in deploy/postgres.
RUN apk add --no-cache ca-certificates postgresql17-client
WORKDIR /app

COPY --from=build /out/api ./api
COPY --from=build /out/adminctl ./adminctl
COPY migrations ./migrations

EXPOSE 8080
ENTRYPOINT ["./api"]
