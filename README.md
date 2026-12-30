# Javed Enterprises

A real-estate marketplace. The website serves public, approved property listings. Sellers and buyers may submit property requests and contact information; the authenticated owner reviews each submission and photo before publication.

Production settings are supplied using the hosting service's variables, not committed to this repository. Set ADMIN_EMAIL, a strong ADMIN_PASSWORD (16+ characters), PUBLIC_ORIGIN (the site's HTTPS URL), HOST=0.0.0.0 and DATA_DIR=/data. Mount a persistent volume at /data; do not commit the database, photos, or credentials. Start with the included Dockerfile or Node.js 24 using npm start. /health returns a health check; /admin is the owner sign-in page.

The public sample properties are illustrative market examples rather than verified listings. Customer-contact information is restricted to the authenticated owner.
