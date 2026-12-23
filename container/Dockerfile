# Conversion image: LibreOffice (no Java), poppler, libvips with libheif, ffmpeg, metric-compatible
# fonts, and the Go job server. Contract and limits: container/README.md.
# Build context is this directory.

FROM golang:1.26-trixie@sha256:e38b9d87c900de416a12351135e18daa9e477a79faa60fcb108f9b8279b85f8c AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY *.go lo-registry.xcu ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/bloopconv .

# `docker build --target test` runs the unit tests; the final image never contains them.
FROM build AS test
RUN go vet ./... && go test -race -count=1 ./...

# Debian's Caladea before its 2020 redraw: only that one has Cambria's widths (all 325 Latin letters, digits and marks
# measured; the redraw keeps 103), so a line of Cambria stays as long as it was. Apache-2.0.
FROM scratch AS caladea
ADD --checksum=sha256:da5afaaa77271c15d71c7c4262c6c7cc777de3636cafff4b23df072295ed81b0 \
    http://snapshot.debian.org/archive/debian/20210814T212851Z/pool/main/f/fonts-crosextra-caladea/fonts-crosextra-caladea_20130214-2.1_all.deb \
    /caladea.deb

FROM debian:trixie-slim@sha256:ab3b3c8c5159eebfca4376430132d53c4d425f869c765ecbe47177a030da575d

# Packages come from dated snapshot.debian.org archives, never the live mirrors, so a rebuild installs the same bytes.
# Bumping the pin is this block (both timestamps and LO_VERSION) plus a regenerated apt.lock: container/README.md,
# "Pinned packages".
ARG DEBIAN_SNAPSHOT=20261206T204446Z
ARG DEBIAN_SECURITY_SNAPSHOT=20261207T015315Z
ARG LO_VERSION=4:26.8.3.1-0+deb13u1
# APT_LOCK=print skips the comparison and prints the installed set to the build log; any other value verifies it.
ARG APT_LOCK=verify

# No recommends: that is what keeps the Java runtime out. libheif-plugin-libde265 is the HEIC decoder.
# Snapshot Release files are long expired by design, hence Check-Valid-Until; their signatures still verify.
# apt.lock is every installed package and version (dpkg-query -W), so a package the pins do not name cannot drift.
RUN --mount=type=bind,source=apt.lock,target=/tmp/apt.lock \
    --mount=type=bind,from=caladea,source=/caladea.deb,target=/tmp/caladea.deb \
    printf '%s\n' \
      'Types: deb' "URIs: http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}/" \
      'Suites: trixie trixie-updates' 'Components: main' \
      'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' '' \
      'Types: deb' "URIs: http://snapshot.debian.org/archive/debian-security/${DEBIAN_SECURITY_SNAPSHOT}/" \
      'Suites: trixie-security' 'Components: main' \
      'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
      > /etc/apt/sources.list.d/debian.sources \
 && printf '%s\n' 'Acquire::Check-Valid-Until "false";' 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/90snapshot \
 && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      "libreoffice-impress=${LO_VERSION}" "libreoffice-writer=${LO_VERSION}" "libreoffice-calc=${LO_VERSION}" \
      poppler-utils libvips-tools libheif1 libheif-plugin-libde265 ffmpeg \
      fonts-crosextra-carlito /tmp/caladea.deb fonts-liberation2 fonts-liberation-sans-narrow fonts-texgyre fonts-noto-core \
      fonts-noto-cjk fontconfig \
 && dpkg-query -W -f='${binary:Package} ${Version}\n' | LC_ALL=C sort > /tmp/apt.lock.new \
 && if [ "${APT_LOCK}" = print ]; then \
      echo "=== apt.lock ==="; cat /tmp/apt.lock.new; echo "=== end ==="; \
    elif ! diff -u /tmp/apt.lock /tmp/apt.lock.new; then \
      echo "apt.lock differs from the installed set; if the change is intended, container/apt.lock becomes:"; \
      echo "=== apt.lock ==="; cat /tmp/apt.lock.new; echo "=== end ==="; exit 1; \
    fi \
 && rm -f /tmp/apt.lock.new \
 && rm -rf /var/lib/apt/lists/* \
 && find / -xdev -perm /6000 -type f -exec chmod a-s {} + \
 && useradd --uid 10001 --user-group --no-create-home --shell /usr/sbin/nologin conv \
 && install -d -o conv -g conv -m 0700 /work

COPY fonts.conf /etc/fonts/conf.d/31-bloop.conf
RUN chmod 0444 /etc/fonts/conf.d/31-bloop.conf && fc-cache -f

COPY --from=build /out/bloopconv /usr/local/bin/bloopconv
COPY lo-registry.xcu /opt/bloop/lo-registry.xcu
RUN chmod 0755 /opt/bloop && chmod 0444 /opt/bloop/lo-registry.xcu

USER conv
WORKDIR /work
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/bloopconv"]
