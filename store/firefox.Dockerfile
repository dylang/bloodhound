# Builds the Firefox add-on the way Mozilla's reviewers do. The WebAssembly depends on the version of
# wasm-ld, so the add-on in the store has to come from here to match theirs.
FROM ubuntu:24.04 AS build
RUN apt-get update && apt-get install -y ca-certificates clang curl git libc6-dev lld
RUN curl -fsSLO --retry 5 --retry-all-errors https://github.com/anomalyco/blood/raw/v0.0.24/tools/install/install.sh \
  && sh install.sh --version 0.0.24
ENV PATH="/root/.blood/bin:$PATH"
WORKDIR /bloodhound
COPY . .
RUN blood pkg fetch && ./build.sh

FROM scratch
COPY --from=build /bloodhound/dist-firefox /
