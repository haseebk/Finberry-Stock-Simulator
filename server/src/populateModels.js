const mongoose = require("mongoose");
const Article = require("./models/Article");
const User = require("./models/User");

require("dotenv").config();
const DB = process.env.REACT_APP_DB || "mongodb://localhost/finberry";

// This script deletes everything in the database first, so it only runs against
// a MongoDB on this machine.
const LOCAL_DB = /^mongodb:\/\/([^@/]*@)?(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|\?|$)/;

const addArticle = async (
    title,
    description,
    content,
    externalLink,
    firstPosted,
    dateLastUpdated,
) => {
    const article = new Article({
        title: title,
        description: description,
        content: content,
        externalLink: externalLink,
        firstPosted: firstPosted,
        author: "Finberry",
        dateLastUpdated: dateLastUpdated,
    })

    await article.save();
    console.log(`Article "${title}" added`);
}

const addUser = async (
    email,
    username,
    firstName,
    lastName,
    preferredName,
    phoneNumber,
    dateOfBirth,
    permissionLevel,
    dateLastUpdated
) => {
    const user = new User({
        email: email,
        username: username,
        firstName: firstName,
        lastName: lastName,
        preferredName: preferredName,
        phoneNumber: phoneNumber,
        dateOfBirth: dateOfBirth,
        permissionLevel: permissionLevel,
        dateLastUpdated: dateLastUpdated
    })

    await user.save();
    console.log(`User ${username} added`);
}

const insertData = async () => {
    if (!LOCAL_DB.test(DB)) {
        throw new Error("Refusing to run: REACT_APP_DB is not a local database, and this deletes everything in it.");
    }
    await mongoose.connect(DB);
    console.log("Dropping current database");
    await mongoose.connection.dropDatabase();

    await addArticle(
        "article 1",
        "First article description",
        "content of first article",
        "link to first article",
        new Date(),
        new Date(),
    );
    await addArticle(
        "article 2",
        "Second article description",
        "content of second article",
        "https://www.google.ca/",
        new Date(),
        new Date(),
    );
    await addUser(
        "baseUser@finberry.com",
        "baseUser",
        "Base",
        "User",
        "Base",
        "01234567890",
        Date.now(),
        0,
        Date.now()
    );
    await addUser(
        "moderatorUser@finberry.com",
        "moderatorUser",
        "Moderator",
        "User",
        "Moderator",
        "01234567890",
        Date.now(),
        0,
        Date.now()
    );
    await addUser(
        "adminUser@finberry.com",
        "adminUser",
        "Admin",
        "User",
        "Admin",
        "01234567890",
        Date.now(),
        0,
        Date.now()
    );
}

insertData()
    .catch((e) => {
        console.error(e.message);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
