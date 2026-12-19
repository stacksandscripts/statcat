# The release bundle as an image, so it travels through the same registry, with
# the same pull token and the same signature check, as the images it names.
# ops/verify-release copies /bundle out of it; nothing in it ever runs.
# The build context is the directory scripts/release/make-bundle.ts wrote.
FROM scratch
COPY . /bundle/
